//! Reads and writes the config files of coding apps for the "Conectar" tab.
//!
//! The webview never chooses a path: it names one of a few fixed targets and this module
//! resolves it under the user's home folder. Before replacing a file it keeps the user's
//! original as `<name>.refillmx-backup` (only the first time), writes through a temp file
//! and renames it, refuses symlinks, and gives files that hold the API key mode 0600.
//! Std only, so it can be tested with `rustc --test` without building Tauri.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

const MAX_BYTES: usize = 256 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Target {
    KimiCode,
    Opencode,
    OpencodeKey,
    Continue,
    ContinueEnv,
}

impl Target {
    pub fn parse(id: &str) -> Option<Self> {
        match id {
            "kimi-code" => Some(Self::KimiCode),
            "opencode" => Some(Self::Opencode),
            "opencode-key" => Some(Self::OpencodeKey),
            "continue" => Some(Self::Continue),
            "continue-env" => Some(Self::ContinueEnv),
            _ => None,
        }
    }

    /// Files that contain the API key itself.
    fn secret(self) -> bool {
        matches!(self, Self::KimiCode | Self::OpencodeKey | Self::ContinueEnv)
    }

    pub fn path(self, home: &Path) -> PathBuf {
        match self {
            Self::KimiCode => home.join(".kimi-code").join("config.toml"),
            Self::Opencode => home.join(".config").join("opencode").join("opencode.json"),
            Self::OpencodeKey => home.join(".config").join("refillmx").join("api-key"),
            Self::Continue => home.join(".continue").join("config.yaml"),
            Self::ContinueEnv => home.join(".continue").join(".env"),
        }
    }
}

pub fn home_dir() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .ok_or("No se encontró tu carpeta de usuario.")?;
    let path = PathBuf::from(home);
    if path.is_absolute() {
        Ok(path)
    } else {
        Err("La carpeta de usuario no es una ruta absoluta.".into())
    }
}

fn refuse_symlink(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => Err(format!(
            "{} es un enlace simbólico; configúralo a mano con Copiar.",
            path.display()
        )),
        Ok(meta) if !meta.is_file() => Err(format!("{} no es un archivo.", path.display())),
        _ => Ok(()),
    }
}

pub fn read(target: Target, home: &Path) -> Result<Option<String>, String> {
    let path = target.path(home);
    refuse_symlink(&path)?;
    match fs::read(&path) {
        Ok(bytes) if bytes.len() > MAX_BYTES => Err(format!("{} es demasiado grande.", path.display())),
        Ok(bytes) => String::from_utf8(bytes)
            .map(Some)
            .map_err(|_| format!("{} no es texto UTF-8.", path.display())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("No se pudo leer {}: {error}", path.display())),
    }
}

#[cfg(unix)]
fn open_new(path: &Path, secret: bool, existing_mode: Option<u32>) -> std::io::Result<fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    let mode = if secret { 0o600 } else { existing_mode.unwrap_or(0o644) & 0o777 };
    fs::OpenOptions::new().write(true).create_new(true).mode(mode).open(path)
}

#[cfg(not(unix))]
fn open_new(path: &Path, _secret: bool, _existing_mode: Option<u32>) -> std::io::Result<fs::File> {
    fs::OpenOptions::new().write(true).create_new(true).open(path)
}

#[cfg(unix)]
fn mode_of(meta: &fs::Metadata) -> Option<u32> {
    use std::os::unix::fs::PermissionsExt;
    Some(meta.permissions().mode())
}

#[cfg(not(unix))]
fn mode_of(_meta: &fs::Metadata) -> Option<u32> {
    None
}

/// Writes `content` to the target and returns the path written.
pub fn write(target: Target, home: &Path, content: &str) -> Result<PathBuf, String> {
    if content.len() > MAX_BYTES {
        return Err("La configuración es demasiado grande.".into());
    }
    let path = target.path(home);
    refuse_symlink(&path)?;
    let dir = path.parent().ok_or("Ruta inválida.")?;
    fs::create_dir_all(dir).map_err(|error| format!("No se pudo crear {}: {error}", dir.display()))?;
    let name = path.file_name().and_then(|n| n.to_str()).ok_or("Ruta inválida.")?;

    let existing = fs::metadata(&path).ok();
    if existing.is_some() {
        let backup = dir.join(format!("{name}.refillmx-backup"));
        if fs::symlink_metadata(&backup).is_err() {
            fs::copy(&path, &backup).map_err(|error| format!("No se pudo respaldar {}: {error}", path.display()))?;
            if target.secret() {
                restrict(&backup);
            }
        }
    }

    let temp = dir.join(format!(".{name}.refillmx-tmp"));
    let _ = fs::remove_file(&temp);
    let result = (|| {
        let mut file = open_new(&temp, target.secret(), existing.as_ref().and_then(mode_of))?;
        file.write_all(content.as_bytes())?;
        file.sync_all()?;
        fs::rename(&temp, &path)
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(&temp);
        return Err(format!("No se pudo escribir {}: {error}", path.display()));
    }
    Ok(path)
}

#[cfg(unix)]
fn restrict(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
fn restrict(_path: &Path) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("refillmx-cc-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn only_known_targets_parse() {
        assert_eq!(Target::parse("kimi-code"), Some(Target::KimiCode));
        assert_eq!(Target::parse("../../etc/passwd"), None);
        assert_eq!(Target::parse(""), None);
    }

    #[test]
    fn creates_reads_and_backs_up_once() {
        let home = scratch("backup");
        assert_eq!(read(Target::Opencode, &home).unwrap(), None);
        write(Target::Opencode, &home, "{\"a\":1}\n").unwrap();
        assert_eq!(read(Target::Opencode, &home).unwrap().as_deref(), Some("{\"a\":1}\n"));
        let backup = Target::Opencode.path(&home).with_file_name("opencode.json.refillmx-backup");
        assert!(!backup.exists(), "no backup for a file Kubo created");
        write(Target::Opencode, &home, "{\"a\":2}\n").unwrap();
        assert_eq!(fs::read_to_string(&backup).unwrap(), "{\"a\":1}\n");
        write(Target::Opencode, &home, "{\"a\":3}\n").unwrap();
        assert_eq!(fs::read_to_string(&backup).unwrap(), "{\"a\":1}\n", "first original is kept");
        let _ = fs::remove_dir_all(&home);
    }

    #[cfg(unix)]
    #[test]
    fn secrets_are_private_and_symlinks_refused() {
        use std::os::unix::fs::PermissionsExt;
        let home = scratch("secret");
        let path = write(Target::OpencodeKey, &home, "key\n").unwrap();
        assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);

        let real = home.join("elsewhere.toml");
        fs::write(&real, "x").unwrap();
        fs::create_dir_all(home.join(".kimi-code")).unwrap();
        std::os::unix::fs::symlink(&real, Target::KimiCode.path(&home)).unwrap();
        assert!(write(Target::KimiCode, &home, "y").is_err());
        assert_eq!(fs::read_to_string(&real).unwrap(), "x");
        let _ = fs::remove_dir_all(&home);
    }
}
