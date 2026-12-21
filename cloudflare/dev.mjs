import { createLocalForum } from './local.mjs';

const mf = createLocalForum({
  persist: process.env.LEADBBS_STATE || '.build/state',
  port: Number(process.env.PORT || 8787)
});
console.log('Local LeadBBS test fixture', (await mf.ready).href);
for (const sig of ['SIGTERM','SIGINT']) process.once(sig, async () => {await mf.dispose();});
