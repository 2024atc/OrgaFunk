// Benachrichtigung nur bei tatsächlich offenen, noch nicht erfüllten Einladungen.
function watchInviteNotice(db, user, notice) {
  const email=(user.email||'').trim().toLowerCase();
  if(!notice || !email || email.includes('/')) return ()=>{};
  const summary=notice.querySelector('[data-invite-summary]');
  const lifetime=7*24*60*60*1000;
  let timer=null, sequence=0;
  const unsubscribe=db.collection('einladungsPostfach').doc(email).collection('offen')
    .where('active','==',true).onSnapshot(async snapshot=>{
      const seq=++sequence;
      clearTimeout(timer);
      try {
        const now=Date.now();
        const open=[];
        for(const doc of snapshot.docs){
          const invite=doc.data();
          const created=invite.createdAt?.toMillis?.();
          if(!created || created+lifetime<=now)continue;
          if(!/^[0-9a-f]{48}$/.test(invite.code||'')) {
            // Legacy-Hinweise ohne Code werden nicht als neue, direkt bearbeitbare Einladungen angezeigt.
            continue;
          }
          const [link,member]=await Promise.all([
            db.collection('einladungsLinks').doc(invite.code).get(),
            db.collection('mitgliedschaften').doc(user.uid).collection('organisationen').doc(invite.group).get()
          ]);
          if(!link.exists)continue;
          const d=link.data();
          if(d.email!==email || d.group!==invite.group)continue;
          const scope=d.scope==='standort'?'standort':'gruppe';
          const school=scope==='standort'?d.school:d.group;
          const m=member.exists?member.data():null;
          if(m && m.role===d.role && m.scope===scope && m.school===school)continue;
          open.push({group:invite.group,expires:created+lifetime});
        }
        if(seq!==sequence)return;
        notice.hidden=!open.length;
        if(!open.length)return;
        const groups=[...new Set(open.map(x=>x.group))];
        if(summary)summary.textContent=open.length===1?'Offene Einladung zu „'+groups[0]+'“.':open.length+' offene Einladungen zu '+groups.map(g=>'„'+g+'“').join(', ')+'.';
        timer=setTimeout(()=>{if(seq===sequence)location.reload();},Math.max(1000,Math.min(...open.map(x=>x.expires))-Date.now()));
      }catch(error){
        console.warn('Einladungshinweis konnte nicht geprüft werden:',error);
        if(seq===sequence)notice.hidden=true;
      }
    },error=>{console.warn('Einladungshinweis konnte nicht geladen werden:',error);notice.hidden=true;});
  return ()=>{++sequence;clearTimeout(timer);unsubscribe();};
}
