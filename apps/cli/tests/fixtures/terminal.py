"""Runs a command in a pseudo-terminal, sends keys once a text shows up, and prints everything it wrote.
Usage: terminal.py '<json: {"argv": [...], "steps": [["wait text", "keys"], ...], "rows": 24, "cols": 80}>'
(env comes from the parent; rows and cols are optional)."""
import fcntl, json, os, pty, select, struct, sys, termios, time

spec = json.loads(sys.argv[1])
pid, fd = pty.fork()
if pid == 0:
    if "rows" in spec or "cols" in spec:
        fcntl.ioctl(sys.stdout.fileno(), termios.TIOCSWINSZ, struct.pack("HHHH", spec.get("rows", 24), spec.get("cols", 80), 0, 0))
    os.execvp(spec["argv"][0], spec["argv"])
out = b""
steps = list(spec["steps"])
deadline = time.time() + 20
status = None
while time.time() < deadline:
    ready, _, _ = select.select([fd], [], [], 0.05)
    if ready:
        try:
            chunk = os.read(fd, 4096)
        except OSError:
            chunk = b""
        if not chunk:
            done, code = os.waitpid(pid, os.WNOHANG)
            if done:
                status = code
            break
        out += chunk
    while steps and steps[0][0].encode() in out:
        time.sleep(0.15)
        os.write(fd, steps.pop(0)[1].encode().decode("unicode_escape").encode())
    done, code = os.waitpid(pid, os.WNOHANG)
    if done:
        status = code
        break
if status is None:
    os.kill(pid, 9)
    _, status = os.waitpid(pid, 0)
    out += b"\n__TIMEOUT__"
sys.stdout.write(out.decode("utf8", "replace"))
sys.stdout.write("\n__EXIT__=%d\n" % (os.waitstatus_to_exitcode(status)))
