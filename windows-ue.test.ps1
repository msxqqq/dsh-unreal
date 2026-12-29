$ErrorActionPreference = 'Stop'
$tokens = $null
$errors = $null
$launcher = Join-Path $PSScriptRoot 'windows-ue.ps1'
$ast = [System.Management.Automation.Language.Parser]::ParseFile($launcher, [ref]$tokens, [ref]$errors)
if ($errors) { throw ($errors -join "`n") }
$null = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'windows-picker.ps1'), [ref]$tokens, [ref]$errors)
if ($errors) { throw ($errors -join "`n") }
Set-StrictMode -Version 2
$functions = $ast.EndBlock.Statements | Where-Object { $_ -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $_.Name -in @(
    'Field','LocalPath','ProjectPath','Resolve-ProjectPath','To-Project','Test-SupportedEngine','Get-EditorArguments','Mcp-DescriptorPath','Test-EditorPlugin',
    'Has-Mcp','Has-EditorToolset','New-ProjectDescriptor','Split-CommandLine','Get-Editors') }
. ([scriptblock]::Create(($functions | ForEach-Object { $_.Extent.Text }) -join "`n"))
$editor = [pscustomobject]@{ pid = 42; path = 'C:\Projects\Game.uproject'; preferredPort = 18000 }
function Listener($address, $port, $owner) {
    [pscustomobject]@{ LocalAddress = $address; LocalPort = $port; OwningProcess = $owner }
}
$listeners = @((Listener '127.0.0.1' 8000 42), (Listener '0.0.0.0' 8000 43),
    (Listener '127.0.0.1' 18000 42), (Listener '127.0.0.1' 18001 42), (Listener '::' 18001 43),
    (Listener '127.0.0.1' 18002 42), (Listener '127.0.0.1' 18002 43),
    (Listener '127.0.0.1' 18003 42), (Listener '192.0.2.1' 18003 42))
$result = To-Project $editor $listeners
if (($result.ports -join ',') -ne '18000') { throw 'Only the exclusive loopback port should be accepted.' }
$legacy = Get-EditorArguments $editor.path 18000 8
$modern = Get-EditorArguments $editor.path 18000 9
if ($legacy -notmatch '\[/Script/ModelContextProtocolEngine\.ModelContextProtocolSettings\]:ServerUrlPath=/mcp' -or
    $modern -notmatch '\[/Script/ModelContextProtocol\.ModelContextProtocolSettings\]:ServerUrlPath=/mcp' -or
    @($legacy, $modern | Where-Object { $_ -notmatch 'DefaultBindAddress=127\.0\.0\.1' -or $_ -notmatch '-ModelContextProtocolPort=18000' }).Count) {
    throw 'Launch arguments must use the correct UE version-specific settings and loopback port.'
}
foreach ($minor in 8,9) {
    $path = 'C:\UE Projects\Game.uproject'
    $argv = @(Split-CommandLine (Get-EditorArguments $path 18000 $minor))
    if ($argv.Count -ne 5 -or $argv[0] -ne $path -or $argv[1] -cne '-ModelContextProtocolStartServer' -or
        $argv[2] -cne '-ModelContextProtocolPort=18000' -or $argv[3] -notmatch 'DefaultReuseAddressAndPort=False') {
        throw 'Expected a quoted project and the official Unreal MCP launch flags.'
    }
}

# In-memory installation only: no registry, project files, processes or sockets.
$root = 'C:\MockUE'
$exe = "$root\Engine\Binaries\Win64\UnrealEditor.exe"
$plugins = "$root\Engine\Plugins\Experimental"
$mcp = "$plugins\ModelContextProtocol"
$manifest = "$mcp\ModelContextProtocol.uplugin"
$files = @{}
function Test-Path($LiteralPath, $PathType) { return $files.ContainsKey($LiteralPath) }
function ReadJson($path) { return ConvertFrom-Json -InputObject $files[$path] }
$files[$manifest] = '{"Modules":[{"Name":"ModelContextProtocol"},{"Name":"NewAdapter"},{"Name":"ModelContextProtocolEditorTests"},{"Name":"MacOnly","PlatformAllowList":["Mac"]}]}'
$files["$mcp\Binaries\Win64\UnrealEditor-ModelContextProtocol.dll"] = $true
if (Has-Mcp $exe) { throw 'Missing declared editor module was accepted.' }
$files["$mcp\Binaries\Win64\UnrealEditor-NewAdapter.dll"] = $true
if (-not (Has-Mcp $exe)) { throw 'A different compiled module layout was rejected.' }
foreach ($bad in @('{}','{','{"Modules":[{"Name":"NewAdapter"}]}','{"Modules":[{"Name":"ModelContextProtocol"},{"Name":"../bad"}]}')) {
    $files[$manifest] = $bad
    if (Has-Mcp $exe) { throw 'Invalid MCP descriptor was accepted.' }
}
if (Has-EditorToolset $root) { throw 'Unexpected toolset in empty installation.' }
$editorPlugin = "$plugins\Toolsets\EditorToolset"
$files["$editorPlugin\EditorToolset.uplugin"] = '{"Modules":[{"Name":"EditorToolset","TargetAllowList":["Editor"]}]}'
if (Has-EditorToolset $root) { throw 'An uncompiled EditorToolset was accepted.' }
$files["$editorPlugin\Binaries\Win64\UnrealEditor-EditorToolset.dll"] = $true
if (-not (Has-EditorToolset $root)) { throw 'EditorToolset not detected.' }
$project = New-ProjectDescriptor '5.9' | ConvertTo-Json -Depth 4 | ConvertFrom-Json
if ($project.EngineAssociation -ne '5.9' -or ($project.Plugins.Name -join ',') -cne 'ModelContextProtocol,EditorToolset,AllToolsets' -or
    ($project.Plugins.Enabled -join ',') -cne 'True,True,False') { throw 'Wrong plugins for new project.' }

# Some launchers pass the project path relative to UnrealEditor.exe's directory.
$relativeExe = 'C:\MockUE2\Engine\Binaries\Win64\UnrealEditor.exe'
$relativeDir = 'C:\MockUE2\Engine\Binaries\Win64'
$relativeProject = 'C:\Work\Game\Game.uproject'
$relativeArg = '..\..\..\..\Work\Game\Game.uproject'
$files[$relativeProject] = $true
$fixtureCommandLine = '"' + $relativeExe + '" ' + $relativeArg + ' -SecondBinaries'
function Get-CimInstance($Filter) {
    [pscustomobject]@{ ProcessId = 4242; ExecutablePath = $relativeExe; CommandLine = $fixtureCommandLine }
}
$rows = @(Get-Editors)
if ($rows.Count -ne 1 -or $rows[0].path -cne $relativeProject -or $rows[0].exe -cne $relativeExe -or $rows[0].headless) {
    throw 'Relative project path from the editor command line was not resolved.'
}
$fixtureCommandLine = '"' + $relativeExe + '" -project=' + $relativeArg + ' -SecondBinaries'
$rows = @(Get-Editors)
if ($rows.Count -ne 1 -or $rows[0].path -cne $relativeProject) { throw 'Relative -project= argument was not resolved.' }
if ((Resolve-ProjectPath '\Work\Game\Game.uproject' $relativeDir) -or (Resolve-ProjectPath 'C:Work\Game\Game.uproject' $relativeDir)) {
    throw 'An ambiguous root-relative or drive-relative path was accepted.'
}
$files.Remove($relativeProject)
$fixtureCommandLine = '"' + $relativeExe + '" ' + $relativeArg + ' -SecondBinaries'
if (@(Get-Editors)[0].path) { throw 'A relative project path that does not exist was accepted.' }
'Windows scripts parse; exclusive loopback, UE 5.8/5.9 flags, module validation, relative editor projects and new project toolsets passed.'
