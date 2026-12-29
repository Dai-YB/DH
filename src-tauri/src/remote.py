"""Executed by python3 -I on a trusted SSH workspace. Payload is JSON on stdin."""
import json
import os
from pathlib import Path
import sys
import tempfile

p = json.load(sys.stdin)
root = Path(p['root']).resolve(strict=True)
if not root.is_dir():
    raise ValueError('Not a project directory')
if p['op'] == 'root':
    if not os.access(root, os.R_OK | os.X_OK):
        raise PermissionError('Directory is not readable')
    print(json.dumps(str(root)))
    sys.exit(0)
if str(root) != p['root']:
    raise ValueError('Workspace moved. Reconnect to the project.')
path = root
for part in Path(p['path']).parts:
    if part in ('/', '..') or part.lower() == '.git':
        raise ValueError('Outside workspace')
    path = path / part
    if path.is_symlink():
        raise ValueError('Links are not allowed')
if path.resolve() != path:
    raise ValueError('Workspace changed')
if p['op'] == 'list':
    items = []
    for f in path.iterdir():
        if f.name != '.git' and not f.is_symlink():
            items.append({'name': f.name, 'dir': f.is_dir()})
        if len(items) >= 1000:
            break
    print(json.dumps(sorted(items, key=lambda x: (not x['dir'], x['name']))))
else:
    current = None
    if path.exists():
        if not path.is_file() or path.stat().st_nlink != 1:
            raise ValueError('Only regular files with a single link are supported')
        with path.open('rb') as stream:
            data = stream.read(1048577)
        if len(data) > 1048576 or b'\0' in data:
            raise ValueError('Only UTF-8 text files up to 1 MiB are supported')
        current = data.decode('utf-8')
    if p['op'] == 'read':
        print(json.dumps(current))
    elif p['op'] == 'write':
        if current != p['old']:
            raise ValueError('File changed. Review the diff again.')
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
            temp.write(p['text'].encode('utf-8'))
        try:
            if current is None:
                os.link(temp.name, path)
            else:
                os.chmod(temp.name, path.stat().st_mode & 0o777)
                os.replace(temp.name, path)
        finally:
            Path(temp.name).unlink(missing_ok=True)
        print('true')
