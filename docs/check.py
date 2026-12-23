"""Fails unless every Blood sample in the docs is, word for word, in a file that the compiler checks."""
import pathlib, re, sys
root = pathlib.Path(__file__).parent.parent
code = '\n'.join(f.read_text() for d in ('docs/samples', 'examples', 'pulse/ui') for f in sorted((root/d).rglob('*.blood')) if '.blood' not in f.parts)
pages = [root/'README.md', root/'pulse/ui/README.md', *sorted((root/'docs').glob('*.md'))]
bad = total = 0
for page in pages:
    text = page.read_text()
    for sample in re.findall(r'```blood\n(.*?)```', text, re.S):
        total += 1
        if sample not in code:
            bad += 1
            print(f'{page.relative_to(root)}: not in docs/samples:\n{sample}')
    for link in re.findall(r'\]\(([^)#:]+)(?:#[^)]*)?\)', text):
        if not (page.parent/link).exists():
            bad += 1
            print(f'{page.relative_to(root)}: no such file: {link}')
print(f'{total} samples in {len(pages)} pages, {bad} problems')
sys.exit(bad > 0 or total == 0)
