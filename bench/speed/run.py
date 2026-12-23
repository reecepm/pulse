"""Measures Pulse against a model on this machine that writes at a steady pace. Needs Go, Python 3 and blood.

    python3 bench/speed/run.py [ROUNDS]"""
import os, pathlib, statistics, subprocess, sys, tempfile, time
here = pathlib.Path(__file__).parent
addr = '127.0.0.1:18098'
rounds = int(sys.argv[1]) if len(sys.argv) > 1 else 5
def show(what, unit, seen):
    print(f'{what:<44}{statistics.median(seen):>9.4g} {unit:<8} {min(seen):.4g} to {max(seen):.4g}', flush=True)
with tempfile.TemporaryDirectory() as made:
    server, speed = f'{made}/server', f'{made}/speed'
    subprocess.run(['go', 'build', '-o', server, 'main.go'], cwd=here, check=True)
    subprocess.run(['blood', 'build', '--release', 'speed.main', '-o', speed], cwd=here.parent.parent, check=True, stdin=subprocess.DEVNULL)
    running = subprocess.Popen([server, addr], stdin=subprocess.DEVNULL)
    def run(what, how, path):
        """What it printed, the processor time in seconds and the peak memory in MB."""
        p = subprocess.Popen([speed, what, str(how), f'http://{addr}/{path}'], stdout=subprocess.PIPE, text=True)
        text = p.stdout.read()
        _, status, used = os.wait4(p.pid, 0)
        if status: sys.exit(f'{what} {how} failed')
        return text, used.ru_utime + used.ru_stime, used.ru_maxrss / (2**20 if sys.platform == 'darwin' else 2**10)
    try:
        time.sleep(.3)
        for how, name in ('one', 'tools one after another'), ('parallel', 'tools in parallel'), ('early', 'tools marked early'):
            show(f'agent, {name}', 's', [int(run('agent', how, 'agent/40')[0]) / 1000 for _ in range(rounds)])
        show('one request after a warm-up', 'ms', [int(us) / 1000 for us in run('turns', 40 * rounds, 'text/1/0')[0].split()])
        seen = []
        for _ in range(rounds):
            text, cpu, memory = run('many', 900, 'text/200/20')
            pieces, failed = map(int, text.split())
            if failed or pieces != 900 * 200: sys.exit(f'{failed} chats failed, {pieces} pieces')
            seen.append((cpu / pieces * 1e6, memory))
        show('900 chats at once, processor per piece', 'us', [s[0] for s in seen])
        show('900 chats at once, peak memory', 'MB', [s[1] for s in seen])
        show('the program', 'kB', [os.path.getsize(speed) / 1000])
    finally:
        running.kill()
