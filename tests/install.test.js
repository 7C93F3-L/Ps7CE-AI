"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), { spawnSync } = require("node:child_process");
const root = path.resolve(__dirname,".."), windows = process.platform === "win32";
function fixture() {
  const base = path.join(root,"artifacts","installer-tests"); fs.mkdirSync(base,{recursive:true});
  const dir = path.join(fs.mkdtempSync(path.join(base,"case-")),"测试 安装");
  fs.mkdirSync(dir);
  return { dir, info:path.join(dir,"Adobe/UXP/PluginsInfo/v1/PS.json"), target:path.join(dir,"Adobe/UXP/Plugins/External/com.ps7ce.photoshop") };
}
function run(dir, { plan = false, running = false, scriptRoot = root, useEnvironmentRoot = false, lockList = false } = {}) {
  const command = `[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
function Get-Process { [CmdletBinding()] param([string]$Name) ${running ? "[pscustomobject]@{ ProcessName = 'Photoshop' }" : ""} }
${lockList ? "$lock = [IO.File]::OpenRead((Join-Path $env:PS7CE_TEST_ROOT 'Adobe/UXP/PluginsInfo/v1/PS.json'))" : ""}
& $env:PS7CE_INSTALL_SCRIPT ${useEnvironmentRoot ? "" : "-AppDataRoot $env:PS7CE_TEST_ROOT"} ${plan ? "-PlanOnly" : "-PassThru | ConvertTo-Json -Depth 55"}`;
  return spawnSync("powershell.exe",["-NoProfile","-NonInteractive","-Command",command],{env:{...process.env,...(useEnvironmentRoot?{APPDATA:dir}:{}),PS7CE_INSTALL_SCRIPT:path.join(scriptRoot,"scripts/install-local.ps1"),PS7CE_TEST_ROOT:dir},encoding:"utf8"});
}
test("installer planning makes no filesystem changes",{skip:!windows},()=>{
  const f=fixture(), result=run(f.dir,{plan:true});
  assert.equal(result.status,0,result.stderr);
  const plan=JSON.parse(result.stdout); assert.equal(plan.target,f.target);
  assert.equal(fs.existsSync(f.info),false); assert.equal(fs.existsSync(path.join(f.dir,"Adobe")),false);
});
test("relocated installer uses the new user's APPDATA and installs self-contained workflows",{skip:!windows},()=>{
  const f=fixture(), relocated=path.join(f.dir,"移动后的 安装包");
  fs.mkdirSync(path.join(relocated,"scripts"),{recursive:true});
  for(const name of ["install-local.ps1","plugin-local.ps1"]) fs.copyFileSync(path.join(root,"scripts",name),path.join(relocated,"scripts",name));
  fs.cpSync(path.join(root,"plugin"),path.join(relocated,"plugin"),{recursive:true});
  const result=run(f.dir,{scriptRoot:relocated,useEnvironmentRoot:true});assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stdout).target,f.target);
  const info=JSON.parse(fs.readFileSync(f.info,"utf8"));
  assert.equal(info.plugins[0].path,"$localPlugins\\External\\com.ps7ce.photoshop");
  const manifest=JSON.parse(fs.readFileSync(path.join(f.target,"manifest.json"),"utf8"));
  assert.equal(info.plugins[0].name,"Ps7CE-AI");
  assert.equal(manifest.name,info.plugins[0].name);
  assert.equal(manifest.entrypoints[0].label.default,manifest.name);
  const runtime=require(path.join(f.target,"src/workflow.js"));
  const graph=runtime.buildFreeWorkflow(runtime.DEFAULTS,{width:512,height:512},1,"test");
  assert.equal(graph["10"].class_type,"SaveImage");
});
test("Windows installer and update preserve other plugins and settings and back up the previous files",{skip:!windows},()=>{
  const f=fixture();fs.mkdirSync(path.dirname(f.info),{recursive:true});
  const other={pluginId:"com.example.other",status:"enabled",path:"keep-me"};
  fs.writeFileSync(f.info,JSON.stringify({plugins:[other],custom:{preserved:true}}));
  const config=path.join(f.dir,"Adobe/UXP/PluginsStorage/PHSP/27/External/com.ps7ce.photoshop/LocalStorage/keep.json");
  fs.mkdirSync(path.dirname(config),{recursive:true});fs.writeFileSync(config,'{"keep":true}');
  let result=run(f.dir);assert.equal(result.status,0,result.stderr);
  const first=JSON.parse(result.stdout), registration=JSON.parse(fs.readFileSync(f.info,"utf8"));
  assert.deepEqual(registration.plugins.find(x=>x.pluginId===other.pluginId),other);
  assert.deepEqual(registration.custom,{preserved:true});assert.equal(registration.plugins.length,2);
  assert.equal(fs.readFileSync(config,"utf8"),'{"keep":true}');
  assert.ok(fs.existsSync(path.join(f.target,"index.html"))); assert.ok(fs.existsSync(path.join(first.backup,"PS.json")));
  fs.writeFileSync(path.join(f.target,"main.js"),"previous plugin contents");
  fs.writeFileSync(path.join(f.target,"obsolete.js"),"legacy workflow");
  result=run(f.dir);assert.equal(result.status,0,result.stderr);
  const updated=JSON.parse(result.stdout);
  assert.ok(updated.replaced);
  assert.equal(fs.existsSync(path.join(f.target,"obsolete.js")),false);
  assert.ok(fs.existsSync(path.join(updated.backup,"plugin/obsolete.js")));
  assert.equal(fs.readFileSync(path.join(updated.backup,"plugin/main.js"),"utf8"),"previous plugin contents");
  assert.equal(fs.readFileSync(path.join(f.target,"main.js"),"utf8"),fs.readFileSync(path.join(root,"plugin/main.js"),"utf8"));
  assert.equal(JSON.parse(fs.readFileSync(f.info,"utf8")).plugins.length,2);
  assert.equal(fs.readFileSync(config,"utf8"),'{"keep":true}');
});
test("installer refuses writes while Photoshop is running or the registration list is malformed",{skip:!windows},()=>{
  const busy=fixture(), result=run(busy.dir,{running:true});
  assert.notEqual(result.status,0);assert.equal(fs.existsSync(path.join(busy.dir,"Adobe")),false);
  const invalid=fixture();fs.mkdirSync(path.dirname(invalid.info),{recursive:true});
  const contents='{"plugins":"invalid"}';fs.writeFileSync(invalid.info,contents);
  const failed=run(invalid.dir);assert.notEqual(failed.status,0);
  assert.equal(fs.readFileSync(invalid.info,"utf8"),contents);assert.equal(fs.existsSync(invalid.target),false);
});
test("Windows entries run immediately, pause after success or failure and retain the exit code",()=>{
  for(const name of ["Install","Uninstall"]) {
    const cmd=fs.readFileSync(path.join(root,"installer",name+".cmd"),"utf8");
    assert.ok(cmd.includes(name.toLowerCase()+"-local.ps1"));
    assert.match(cmd,/-NonInteractive/);
    const lines=cmd.split(/\r?\n/);
    const result=lines.indexOf('set "result=%errorlevel%"');
    assert.ok(result>0 && lines[result-1].includes("-File "));
    assert.equal(lines.indexOf("pause"),result+2);
    assert.equal(lines[result+3],"exit /b %result%");
    assert.match(cmd,/:missing\r?\necho [^\r\n]+\r?\npause\r?\nexit \/b 1/);
    assert.doesNotMatch(cmd,/Read-Host|MessageBox|WindowStyle|choice/i);
  }
});

function uninstall(dir,{plan=false,running=false}={}) {
  const command=`[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
function Get-Process { [CmdletBinding()] param([string]$Name) ${running?"[pscustomobject]@{ProcessName='Photoshop'}":""} }
& $env:PS7CE_UNINSTALL_SCRIPT -AppDataRoot $env:PS7CE_TEST_ROOT ${plan?"-PlanOnly":"-PassThru | ConvertTo-Json -Depth 10"}`;
  return spawnSync("powershell.exe",["-NoProfile","-NonInteractive","-Command",command],{env:{...process.env,PS7CE_UNINSTALL_SCRIPT:path.join(root,"scripts/uninstall-local.ps1"),PS7CE_TEST_ROOT:dir},encoding:"utf8"});
}
function installedFixture() {
  const f=fixture();fs.mkdirSync(f.target,{recursive:true});fs.writeFileSync(path.join(f.target,"test.txt"),"plugin");
  fs.mkdirSync(path.dirname(f.info),{recursive:true});
  fs.writeFileSync(f.info,JSON.stringify({plugins:[{pluginId:"com.ps7ce.photoshop"},{pluginId:"com.example.other",path:"keep"}],custom:42}));
  f.data=path.join(f.dir,"Adobe/UXP/PluginsStorage/PHSP/27/External/com.ps7ce.photoshop");
  f.other=path.join(f.dir,"Adobe/UXP/PluginsStorage/PHSP/27/External/com.example.other");
  f.backup=path.join(f.dir,"Adobe/UXP/Ps7CEBackups/old");
  for(const folder of [f.data,f.other,f.backup]){fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,"keep.txt"),"contents");}
  return f;
}
test("if PS.json is locked during update, the prior installation is restored",{skip:!windows},()=>{
  const f=installedFixture(), before=fs.readFileSync(f.info,"utf8");
  const result=run(f.dir,{lockList:true});
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/Backup:/);
  assert.equal(fs.readFileSync(f.info,"utf8"),before);
  assert.deepEqual(fs.readdirSync(path.dirname(f.info)),["PS.json"]);
  assert.deepEqual(fs.readdirSync(f.target),["test.txt"]);
  assert.equal(fs.readFileSync(path.join(f.target,"test.txt"),"utf8"),"plugin");
});
test("uninstall clears AI data across Photoshop versions, preserves PPT and is repeatable",{skip:!windows},()=>{
  const f=installedFixture(), uxp=path.join(f.dir,"Adobe/UXP");
  const old=path.join(uxp,"PluginsStorage/PHSP/25/External/com.ps7ce.photoshop");
  const ppt=["Plugins/External/com.ps7ce.ppt","PluginsStorage/PHSP/27/External/com.ps7ce.ppt","Ps7CE-PPTBackups"].map(x=>path.join(uxp,x));
  for(const folder of [old,...ppt]){fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,"keep.txt"),"original");}
  const temps=["ai-"+"a".repeat(32),"20261225-234556-123-abcdef01","b".repeat(32),"ppt-"+"c".repeat(32)].map(x=>path.join(path.dirname(f.info),"PS.json.ps7ce-"+x+".tmp"));
  for(const file of temps) fs.writeFileSync(file,"temporary");
  const preview=uninstall(f.dir,{plan:true});
  assert.equal(preview.status,0,preview.stderr);
  assert.ok(JSON.parse(preview.stdout).targets.includes(old));
  assert.ok(!JSON.parse(preview.stdout).targets.includes(temps[3]));
  assert.ok(fs.existsSync(f.target));
  let result=uninstall(f.dir);assert.equal(result.status,0,result.stderr);
  assert.equal(fs.existsSync(f.target),false);assert.ok(!fs.existsSync(old));
  for(const folder of ppt) assert.equal(fs.readFileSync(path.join(folder,"keep.txt"),"utf8"),"original");
  assert.deepEqual(temps.map(file=>fs.existsSync(file)),[false,false,false,true]);
  const info=JSON.parse(fs.readFileSync(f.info,"utf8"));assert.equal(info.custom,42);assert.deepEqual(info.plugins,[{pluginId:"com.example.other",path:"keep"}]);
  assert.equal(fs.existsSync(f.data),false);assert.equal(fs.existsSync(f.backup),false);
  assert.equal(fs.readFileSync(path.join(f.other,"keep.txt"),"utf8"),"contents");
  result=uninstall(f.dir);assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout).removed,[]);
});
test("uninstall refuses running Photoshop, malformed registration and linked contents before any mutation",{skip:!windows},()=>{
  const f=installedFixture(), before=fs.readFileSync(f.info,"utf8");
  assert.notEqual(uninstall(f.dir,{running:true}).status,0);
  assert.equal(fs.readFileSync(f.info,"utf8"),before);assert.ok(fs.existsSync(f.target));
  fs.writeFileSync(f.info,'{"plugins":"invalid"}');assert.notEqual(uninstall(f.dir).status,0);assert.ok(fs.existsSync(f.data));
  fs.writeFileSync(f.info,before);
  const outside=path.join(f.dir,"outside-uxp");fs.mkdirSync(outside);fs.writeFileSync(path.join(outside,"safe.txt"),"preserve");
  fs.symlinkSync(outside,path.join(f.target,"linked"),"junction");
  assert.notEqual(uninstall(f.dir).status,0);
  assert.equal(fs.readFileSync(f.info,"utf8"),before);assert.equal(fs.readFileSync(path.join(outside,"safe.txt"),"utf8"),"preserve");
});

test("install and uninstall reject a foreign manifest and linked storage before writing",{skip:!windows},()=>{
  const f=installedFixture(), before=fs.readFileSync(f.info,"utf8"), manifest=path.join(f.target,"manifest.json");
  fs.writeFileSync(manifest,JSON.stringify({id:"com.ps7ce.ppt"}));
  for(const action of [run,uninstall]) assert.notEqual(action(f.dir).status,0);
  fs.writeFileSync(manifest,JSON.stringify({id:"com.ps7ce.photoshop"}));
  fs.symlinkSync(f.other,path.join(f.target,"linked"),"junction");
  assert.notEqual(run(f.dir).status,0);
  assert.equal(fs.readFileSync(f.info,"utf8"),before);
  assert.equal(fs.readFileSync(path.join(f.other,"keep.txt"),"utf8"),"contents");
});
