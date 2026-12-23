#!/usr/bin/env python3
"""Create a minimal complete, secret-free Docker build context from the working tree."""
import argparse
import hashlib
import pathlib
import tarfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
OMIT = {'node_modules', '.next', '.turbo', '.git', '.media', '.karaoke', '.quarantine', '__pycache__', 'target'}
SENSITIVE_SUFFIXES = ('.jks', '.keystore', '.p12', '.pfx', '.pem', '.key', '.sql', '.sql.gz', '.tgz', '.tar.gz', '.tsbuildinfo', '.log')


def keep(info):
    parts = pathlib.PurePosixPath(info.name).parts
    if any(p in OMIT or p == '.env' or p.startswith('.env.') for p in parts):
        return None
    if info.name.endswith(SENSITIVE_SUFFIXES) or '.tmp-' in info.name:
        # Prisma migrations are executable SQL source, not database dumps or
        # credentials. Without this exception a new untracked migration reaches
        # the image as an empty directory and `migrate deploy` fails P3015.
        is_migration = parts[:3] == ('apps', 'api', 'prisma') and info.name.endswith('/migration.sql')
        if not is_migration:
            return None
    # Only root and runtime data directories are excluded, not admin/backups source.
    if info.name.startswith(('apps/api/backups/', 'apps/api/media/', 'apps/api/imports/')):
        return None
    if info.issym() or info.islnk():
        return None
    return info


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('output', type=pathlib.Path)
    args = parser.parse_args()
    output = args.output.resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    with tarfile.open(output, 'w:gz') as archive:
        for folder in ['apps/api', 'apps/web', 'packages', 'scripts']:
            archive.add(ROOT / folder, arcname=folder, filter=keep)
        for filename in ['apps/mobile/package.json', 'apps/desktop/package.json', 'package.json', 'package-lock.json', 'docker-compose.prod.yml', '.dockerignore', 'tsconfig.base.json']:
            source = ROOT / filename
            if source.is_file():
                archive.add(source, arcname=filename, filter=keep)
    with tarfile.open(output) as archive:
        names = set(archive.getnames())
        for filename in ['apps/mobile/package.json', 'apps/desktop/package.json', 'apps/api/Dockerfile', 'apps/web/Dockerfile', 'packages/design-tokens/package.json', 'docker-compose.prod.yml', '.dockerignore']:
            if filename not in names:
                raise RuntimeError(f'incomplete context: {filename}')
    digest = hashlib.file_digest(output.open('rb'), 'sha256').hexdigest()
    output.with_name(output.name + '.sha256').write_text(f'{digest}  {output.name}\n')
    print(f'context={output} sha256={digest} bytes={output.stat().st_size}')


if __name__ == '__main__':
    main()
