const {spawn}=require('node:child_process');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const env={...process.env,NEXT_PUBLIC_PIX_RECONCILIATION_PANEL_ENABLED:'true',NEXT_PUBLIC_API_URL:'http://127.0.0.1:3999/api',NEXT_PUBLIC_SUPABASE_URL:'http://127.0.0.1:3998',NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:'isolated-ui-test-key',NEXT_PUBLIC_SUPABASE_ANON_KEY:''};
async function run(args,cwd=root){
 const child=spawn(process.execPath,args,{cwd,env,stdio:'inherit',windowsHide:true});
 const code=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',resolve)});
 if(code!==0)throw Error(`Frontend verification failed (exit ${code})`);
}
(async()=>{
 await run(['node_modules/next/dist/bin/next','build'],path.join(root,'apps/merchant-web'));
 await run(['node_modules/@playwright/test/cli.js','test','--config=playwright.mvp13c-reconciliation.config.cjs']);
})().catch(e=>{console.error(e.message);process.exitCode=1});
