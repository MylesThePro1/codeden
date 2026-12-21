Set-Location 'E:\Workspaces\codeden\build-mine4'
$env:npm_config_userconfig = 'C:\Users\mstud\AppData\Local\Temp\opencode\empty-npmrc'
$env:CODEDEN_BUILD_SUFFIX = 'mine.4'
pnpm desktop:dist
exit $LASTEXITCODE
