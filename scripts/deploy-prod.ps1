param(
  [string]$ServerHost = "root@193.151.152.85",
  [string]$RemoteDir = "/music"
)

$ErrorActionPreference = "Stop"

Write-Host "Running lint and typecheck..."
npm run lint
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm run typecheck
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "Syncing apps/ and packages/ to ${ServerHost}:${RemoteDir}..."
# Join-Path yields a backslash Windows path (C:\...\x.tar.gz); MSYS tar reads the
# leading "C:" as a remote hostname ("Cannot connect to C:"). Convert to a forward-
# slash path (/c/Users/.../x.tar.gz) so the tar that ships with Git Bash can write it.
$archiveWin = Join-Path $env:TEMP "kanzhe-deploy.tar.gz"
# Convert the Windows path to an MSYS path for the Git-Bash tar:
#   C:\Users\...\x.tar.gz  ->  /c/Users/.../x.tar.gz
$archive = "/" + $archiveWin.Substring(0,1).ToLower() + $archiveWin.Substring(2).Replace("\\", "/")
# Never ship local runtime data, build output or secrets. apps/api/imports,
# .media and backups can be gigabytes on a developer machine and used to blow
# the upload up to 225MB; .env files carry local credentials and must never
# overwrite the server's. (.env.example is kept so the template stays in sync.)
tar -czf $archive `
  --exclude="node_modules" --exclude=".next" --exclude="android" --exclude=".expo" --exclude="dist" `
  --exclude=".turbo" --exclude="*.tsbuildinfo" --exclude="*.log" `
  --exclude="apps/api/imports" --exclude="apps/api/.media" --exclude="apps/api/backups" --exclude="apps/api/.quarantine" `
  --exclude=".env" --exclude=".env.local" --exclude=".env.bak-*" `
  --exclude=".env.production" --exclude=".env.production.local" --exclude=".env.development" --exclude=".env.test" `
  apps/api apps/web packages package.json package-lock.json
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

scp $archive "${ServerHost}:/tmp/kanzhe-deploy.tar.gz"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

ssh $ServerHost "tar -xzf /tmp/kanzhe-deploy.tar.gz -C $RemoteDir && rm -f /tmp/kanzhe-deploy.tar.gz && docker compose -f $RemoteDir/docker-compose.prod.yml --env-file $RemoteDir/.env -p music build migrate && docker compose -f $RemoteDir/docker-compose.prod.yml --env-file $RemoteDir/.env -p music run --rm migrate && docker compose -f $RemoteDir/docker-compose.prod.yml --env-file $RemoteDir/.env -p music up -d --build api web"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Remove-Item -Force $archive -ErrorAction SilentlyContinue
Write-Host "Deploy complete."
