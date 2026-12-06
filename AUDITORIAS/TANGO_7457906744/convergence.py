import hashlib
import json
import pathlib
import re
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[2]
PAIRS = [(27, '380d72ad2aa2a65da2ab0b65097fbe5810f80be1', 'adf36161e0c8455568c3136b84df7cdd7be1e64d'),
         (28, '83cbd9202f1d6d56c677170c6302e82c17700ebd', 'e2008ee78fda0049019b73c2bce23fe662ed8881')]

def git(*args):
    return subprocess.check_output(['git', '-C', str(ROOT), *args]).decode('utf-8')

result = []
for pr, old, current in PAIRS:
    paths = git('diff', '--name-only', old + '^', old).splitlines()
    entry = {'pr': pr, 'original': old, 'canonical': current,
             'mergeBase': git('merge-base', old, current).strip(),
             'exclusiveCounts': git('rev-list', '--left-right', '--count', old + '...' + current).strip().split(),
             'files': []}
    for path in paths:
        before = git('show', old + ':' + path)
        after = git('show', current + ':' + path)
        blob_old = git('rev-parse', old + ':' + path).strip()
        blob_current = git('rev-parse', current + ':' + path).strip()
        file = {'path': path, 'originalBlob': blob_old, 'canonicalBlob': blob_current,
                'byteIdentical': blob_old == blob_current,
                'originalSha256': hashlib.sha256(before.encode()).hexdigest(),
                'canonicalSha256': hashlib.sha256(after.encode()).hexdigest(), 'hunks': []}
        patch = git('diff', '--unified=0', old + '^', old, '--', path)
        for block in re.split(r'(?=^@@ )', patch, flags=re.M)[1:]:
            lines = block.splitlines()
            added = [s[1:] for s in lines[1:] if s.startswith('+') and not s.startswith('+++') and s[1:].strip()]
            found, missing = [], []
            for line in added:
                matches = [i + 1 for i, candidate in enumerate(after.splitlines()) if candidate.strip() == line.strip()]
                if matches:
                    found.append({'text': line.strip(), 'lines': matches})
                else:
                    missing.append(line.strip())
            file['hunks'].append({'originalRange': lines[0], 'exactAddedLinesPresent': found,
                                  'addedLinesRequiringSemanticReview': missing})
        entry['files'].append(file)
    result.append(entry)

out = pathlib.Path(__file__).with_name('convergence.json')
out.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
for entry in result:
    for f in entry['files']:
        missing = sum(len(h['addedLinesRequiringSemanticReview']) for h in f['hunks'])
        print(entry['pr'], f['path'], 'IDENTICAL' if f['byteIdentical'] else 'DIFFERENT', 'hunks=' + str(len(f['hunks'])), 'semantic_lines=' + str(missing))
