"""Runs examples/check for every provider against main.go. Needs Go, Python 3 and blood."""
import os, pathlib, subprocess, sys, tempfile, time
here = pathlib.Path(__file__).parent
addr = '127.0.0.1:18097'
kinds = 'anthropic openai xai gemini openrouter deepseek groq mistral together fireworks cerebras'.split()
expected = 'ready', '{"name":"Paris","capital":true}', 'right, 3 steps', '3 and 4.'
with tempfile.TemporaryDirectory() as made:
    mock, check = f'{made}/mock', f'{made}/check'
    subprocess.run(['go', 'build', '-o', mock, 'main.go'], cwd=here, check=True)
    subprocess.run(['blood', 'build', 'check.main', '-o', check], cwd=here.parent.parent, check=True, stdin=subprocess.DEVNULL)
    server = subprocess.Popen([mock, addr], stdin=subprocess.DEVNULL)
    def ask(kind, key):
        env = {**os.environ, 'API_KEY': key, 'BASE_URL': f'http://{addr}/{kind}'}
        return subprocess.run([check, kind, 'some-model'], capture_output=True, text=True, timeout=30, env=env)
    def told(ok, what, p):
        print('ok    ' if ok else 'FAILED', what, '' if ok else p.stdout + p.stderr)
        return ok
    try:
        time.sleep(.3)
        good = []
        for kind in kinds:
            p = ask(kind, 'mock')
            good.append(told(p.returncode == 0 and all(x in p.stdout for x in expected), kind, p))
        p = ask('openai', 'wrong')
        good.append(told(p.returncode == 1 and 'Auth 401' in p.stderr, 'a wrong key is refused', p))
        sys.exit(not all(good))
    finally:
        server.kill()
