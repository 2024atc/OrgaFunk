// attendance-shared.js
(function(){
  if (!firebase.apps.length) firebase.initializeApp(window.firebaseConfig);

  const auth = firebase.auth();
  const db   = firebase.firestore();

  async function getUserRole(){
    const u=auth.currentUser;
    if(!u)return '';
    const org=String(sessionStorage.getItem('activeOrganisation')||'').trim();
    try{
      const legacy=await db.collection('rollen').doc(u.uid).get();
      const data=legacy.exists?(legacy.data()||{}):{};
      // MASTER is the only role sourced from the legacy profile.
      if(String(data.school||'').toUpperCase()==='MASTER' && String(data.role||'').toLowerCase()==='admin')return 'admin';
      if(!org)return '';
      const membership=await db.collection('mitgliedschaften').doc(u.uid).collection('organisationen').doc(org).get();
      if(!membership.exists)return '';
      const m=membership.data()||{};
      const role=String(m.role||'nutzer').trim().toLowerCase();
      const active=String(sessionStorage.getItem('activeSchool')||sessionStorage.getItem('school')||'').trim().toLowerCase();
      const own=String(m.school||'').trim().toLowerCase();
      if(m.scope==='standort' && active!==own)return '';
      if(m.scope==='gruppe' && active!==org.toLowerCase() && !active.startsWith(org.toLowerCase()+'__')){
        const groupDoc=await db.collection('Schulen').doc('MASTER').collection('gruppen').doc(org).get();
        const sites=groupDoc.data()?.School||[];
        const allowed=(Array.isArray(sites)?sites:[sites]).some(site=>{
          const name=String(site||'').trim().toLowerCase();
          return active===name || active===org.toLowerCase()+'__'+name;
        });
        if(!allowed)return '';
      }
      return role;
    }catch(e){console.warn('getUserRole() failed:',e);return '';}
  }

  function newNonce(){
    const a = new Uint8Array(16); crypto.getRandomValues(a);
    return Array.from(a).map(x=>x.toString(16).padStart(2,'0')).join('');
  }

  function buildQrPayload(sessionId, nonce){
    return JSON.stringify({ t:'WT', v:1, s:sessionId, n:nonce });
  }

  function parseQrPayload(txt){
    try { const o = JSON.parse(txt); if (o && o.t==='WT' && o.v===1 && o.s && o.n) return o; } catch(e){}
    return null;
  }

  async function assertAdminOrSiFu(){
    const r = await getUserRole();
    if (!['admin','si-fu'].includes(r)) throw new Error('Nur für Admin/Si-Fu.');
  }

  window._att = { auth, db, getUserRole, newNonce, buildQrPayload, parseQrPayload, assertAdminOrSiFu };
})();
