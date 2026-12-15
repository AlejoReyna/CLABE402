```
   ⣤⠤⢴⣿⣿⣿⣯
   ⡎⠓⣺⣼⣿⣿⣿⣇      CLABE 402
   ⢣⣾⣿⣿⣿⣿⣿⣿      Inferencia IA en MXN para tus agentes de código
  ⣰⣿⣿⣿⣿⣿⣿⣿⠟
 ⣰⣿⣿⣿⣿⣿⣿⡿⠁
⠰⢿⣿⣿⣿⢿⣿⠻⣇
⣠⣿⡿⠿⠃⠐⠚⠓⠚⠒⠂
```

Usa Codex, Claude Code, OpenCode o Grok Build con tu saldo en pesos mexicanos, desde el navegador o desde la terminal. Sin editar JSON, TOML ni variables de entorno.

<table>
  <tr>
    <th align="center">Chat web</th>
    <th></th>
    <th align="center">Terminal</th>
  </tr>
  <tr>
    <td valign="middle"><img src="https://cdn.jsdelivr.net/npm/clabe402@0.1.2/img/chat.jpg" alt="Chat de Clabe402 en el navegador" width="460"></td>
    <td valign="middle" align="center"><b>ó</b></td>
    <td valign="middle"><img src="https://cdn.jsdelivr.net/npm/clabe402@0.1.2/img/cli.png" alt="Menú de la CLI de Clabe402" width="460"></td>
  </tr>
  <tr>
    <td valign="top" align="center">
      <p>Abre <a href="https://www.clabe402.xyz/chat/">clabe402.xyz/chat</a><br>Sin instalar nada. Recarga con CoDi desde el mismo chat.</p>
    </td>
    <td></td>
    <td valign="top">
<pre>npx clabe402
npx clabe402 codex
npm i -g clabe402</pre>
    </td>
  </tr>
</table>

Necesitas Node.js 22 o más nuevo y la app que quieras abrir. Si no la tienes, `clabe402` te muestra cómo instalarla; nunca instala programas por ti.

## Primera vez

Al abrir una app sin sesión, la CLI abre `/vincular` en tu navegador. Comprueba que el código `XXXX-XXXX` coincida con el de la terminal y elige **Aprobar**. La terminal recibe su propia llave para tu misma cuenta y saldo.

También puedes entrar con `clabe402 login --correo` (código de seis dígitos por correo), `--voucher` o `--llave`; el dato se pega sin mostrarse y no queda en el historial. `clabe402 logout` cierra la sesión.

## Comandos

| Comando | Qué hace |
| --- | --- |
| `clabe402` | Menú de apps, saldo, recargas y configuración. `m` cambia el modelo, `?` muestra todos los comandos y la última línea enseña el comando de la fila marcada |
| `clabe402 codex\|claude\|opencode\|grok` | Revisa saldo y modelo, configura la app y la abre. Lo que va después de `--` llega tal cual a la app |
| `clabe402 saldo` · `uso` | Tu saldo · el gasto de hoy por modelo |
| `clabe402 recargar [10\|20\|50]` | Cobro CoDi (push al celular o QR) que apruebas tú |
| `clabe402 modelos [--usar ID]` | Modelos del servidor y cuál usar por defecto |
| `clabe402 seguir [--claude] [--modelo ID]` | Retoma tu última sesión de Codex o Claude Code en esta carpeta (en el menú: **Retomar tarea**) |
| `clabe402 antigravity` | Explica por qué Antigravity todavía no se conecta (su CLI solo habla la API de Gemini). No cambia nada |
| `clabe402 doctor` | Revisa servidor, sesión, modelos y apps. Solo lee: no cobra ni enciende la GPU |

Si no hay saldo, `clabe402` ofrece recargar antes de abrir la app. Nada se cobra sin que lo elijas.

## Qué toca en tu computadora

- **Codex:** un perfil aparte, `$CODEX_HOME/clabe402.config.toml`. Tu `config.toml` no cambia.
- **Claude Code:** nada permanente; variables solo para ese proceso y un archivo temporal que se borra al salir.
- **OpenCode y Grok Build:** agregan solo el proveedor `clabe402` a su configuración.
- Antes de cambiar un archivo guarda una copia `.clabe402-backup-AAAAMMDD-HHMMSS`; si está roto, lo deja igual y no abre la app.
- La llave llega a la app solo en su proceso y nunca se escribe en sus archivos. No toca `.bashrc`, `.zshrc` ni los permisos de las apps.
- Tu sesión vive en `~/.config/clabe402/config.json` (permisos 600).

## Variables

`CLABE402_URL` (otro servidor) · `CLABE402_API_KEY` (usa esta llave sin guardarla) · `CLABE402_MODEL` (modelo por defecto) · `CLABE402_PHONE` (celular para CoDi push) · `CLABE402_CONFIG_DIR` · `CLABE402_NO_OPEN` (no abrir el navegador) · `NO_COLOR`.

Sin terminal interactiva `clabe402` no espera respuestas: si falta algo, sale con un mensaje claro.

Códigos de salida: `0` bien · `1` error · `2` falta sesión, saldo o terminal · `3` la GPU no respondió · `4` la app no está instalada · `130` Ctrl+C. Si la app corre, devuelve el código de la app.

## Desarrollo

```sh
pnpm install
pnpm --filter clabe402 build
pnpm --filter clabe402 test
node apps/cli/dist/main.js --help
```

## Licencia

Propietaria. Copyright (c) 2026 Alexis Reyna, todos los derechos reservados. Solo se permite instalarla y ejecutarla para conectarse a Clabe402. Ver `LICENSE`.
