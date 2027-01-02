const {app}=require('electron'),fs=require('fs'),path=require('path'),root=path.resolve('.'),ud=path.join(root,'ud');
fs.mkdirSync(ud,{recursive:true});fs.mkdirSync('out',{recursive:true});fs.writeFileSync(path.join(ud,'settings.json'),JSON.stringify({seenWelcome:true,recMic:true,folder:path.join(ud,'out')}));
app.setPath('userData',ud);const log=t=>fs.appendFileSync(path.join(root,'out','log.txt'),t+'\n');
const ce=console.error;console.error=(...a)=>{log('ERR '+a.map(x=>x?.stack||x).join(' '));};
setTimeout(()=>{log('OUT OF TIME');app.exit(1)},120000);
require('./try.js')().catch(e=>{log('TEST BROKE '+e.stack);app.exit(1)});
