const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { inflateRawSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const apk = path.resolve(process.argv[2] || path.join(root, 'apps/merchant-mobile/android/app/build/outputs/apk/dev/debug/app-dev-debug.apk'));
const sdk = process.env.ANDROID_HOME || path.join(process.env.LOCALAPPDATA || '', 'Android/Sdk');
const tools = path.join(sdk, 'build-tools', fs.readdirSync(path.join(sdk, 'build-tools')).filter(x => /^\d/.test(x)).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}))[0]);
const bytes = fs.readFileSync(apk);
const files = new Map();
let eocd = bytes.length - 22;
for (; eocd >= Math.max(0,bytes.length-65557); eocd--) if (bytes.readUInt32LE(eocd) === 0x06054b50) break;
assert.ok(eocd >= 0, 'ZIP directory not found');
let offset = bytes.readUInt32LE(eocd+16);
const count = bytes.readUInt16LE(eocd+10);
for(let i=0;i<count;i++) {
  assert.equal(bytes.readUInt32LE(offset),0x02014b50);
  const method=bytes.readUInt16LE(offset+10), compressed=bytes.readUInt32LE(offset+20),uncompressed=bytes.readUInt32LE(offset+24),nameLength=bytes.readUInt16LE(offset+28),extra=bytes.readUInt16LE(offset+30),comment=bytes.readUInt16LE(offset+32),local=bytes.readUInt32LE(offset+42);
  const name=bytes.subarray(offset+46,offset+46+nameLength).toString();
  if(name.startsWith('assets/') && /\.(js|json|html|css)$/.test(name)) {
    assert.ok(uncompressed<20*1024*1024);
    const begin=local+30+bytes.readUInt16LE(local+26)+bytes.readUInt16LE(local+28),raw=bytes.subarray(begin,begin+compressed);
    const content=(method===0?raw:inflateRawSync(raw)).toString('utf8');
    assert.ok(!/-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/.test(content),`${name}: private key`);
    assert.ok(!/sb_secret_[A-Za-z0-9_-]{20,}/.test(content),`${name}: secret Supabase key`);
    for(const match of content.matchAll(/eyJ[A-Za-z0-9_-]+\.([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+/g)) {
      let payload;try{payload=JSON.parse(Buffer.from(match[1],'base64url'));}catch{continue;}
      assert.notEqual(payload.role,'service_role',`${name}: service role JWT`);
    }
    files.set(name,content);
  }
  assert.ok(!/(?:google-services|service-account|credentials)\.json$/i.test(name),`Forbidden credentials file ${name}`);
  offset += 46+nameLength+extra+comment;
}
const capacitor=JSON.parse(files.get('assets/capacitor.config.json'));
assert.equal(capacitor.server.url,undefined);assert.equal(capacitor.server.androidScheme,'https');assert.equal(capacitor.server.cleartext,false);
assert.deepEqual(capacitor.cordova.accessOrigins,['https://localhost','https://api2.kigula.dpdns.org','https://supabase-dev.kigula.dpdns.org']);
assert.equal(capacitor.android.minWebViewVersion,109);
assert.equal(capacitor.server.errorPath,'webview-required.html');
assert.ok(files.get('assets/public/webview-required.html')?.includes('WebView'));
const info=JSON.parse(files.get('assets/public/build-info.json'));assert.equal(info.environment,'dev');assert.equal(info.browserTest,false);
const run=(name,args)=>execFileSync(path.join(tools,name),args,{encoding:'utf8'});
const badging=run(process.platform==='win32'?'aapt2.exe':'aapt2',['dump','badging',apk]);
assert.match(badging,/package: name='com\.pedehub\.gestor\.dev'/);assert.match(badging,/versionName='0\.1\.0-dev'/);assert.match(badging,/(?:minSdkVersion|sdkVersion):'26'/);assert.match(badging,/targetSdkVersion:'37'/);
const permissions=badging.split(/\r?\n/).filter(l=>l.startsWith('uses-permission:')).map(l=>l.match(/name='([^']+)'/)?.[1]).filter(Boolean);
assert.ok(!permissions.some(p=>/BLUETOOTH|LOCATION|CONTACTS|READ_SMS/.test(p)));
const java=path.join(process.env.JAVA_HOME || (process.platform==='win32'?'C:/Program Files/Android/Android Studio/jbr':''),'bin',process.platform==='win32'?'java.exe':'java');
const signing=execFileSync(java,['-jar',path.join(tools,'lib/apksigner.jar'),'verify','--verbose','--print-certs',apk],{encoding:'utf8'});
assert.match(signing,/Signer #1 certificate DN: [^\r\n]*CN=Android Debug/);
assert.match(signing,/Verified using v2 scheme \(APK Signature Scheme v2\): true/);
const resources=run(process.platform==='win32'?'aapt2.exe':'aapt2',['dump','resources',apk]);
const fcmConfigured=/string\/google_app_id\s*\r?\n\s*\(\) "[^"]+"/.test(resources) && /string\/gcm_defaultSenderId\s*\r?\n\s*\(\) "[^"]+"/.test(resources) && /string\/project_id\s*\r?\n\s*\(\) "pedehub"/.test(resources);
const report={apk,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),version:'0.1.0-dev',packageId:'com.pedehub.gestor.dev',minSdk:26,targetSdk:37,signature:'Android Debug; development only',certificateSha256:signing.match(/Signer #1 certificate SHA-256 digest: ([a-f0-9]+)/i)?.[1],publicConfigurationPresent:info.configured,fcmConfigured,permissions,assetsChecked:files.size};
const destination=path.join(root,'apps/merchant-mobile/android/app/build/apk-inspection.json');fs.writeFileSync(destination,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
