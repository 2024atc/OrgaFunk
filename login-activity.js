(() => {
  const pending = new Map();

  async function record(user, db) {
    const token = await user.getIdTokenResult();
    const authTime = token.claims.auth_time;
    if (!Number.isInteger(authTime) || authTime <= 0) return;
    const ref = db.collection('rollen').doc(user.uid);
    await db.runTransaction(async transaction => {
      const profile = await transaction.get(ref);
      if (!profile.exists || (profile.data().lastLogin || 0) >= authTime) return;
      transaction.update(ref, {lastLogin: authTime});
    });
  }

  window.recordOrgaFunkLogin = (user, db) => {
    if (!user) return Promise.resolve();
    if (pending.has(user.uid)) return pending.get(user.uid);
    const promise = record(user, db).catch(error => {
      console.warn('OrgaFunk: Letzter Login konnte nicht gespeichert werden.', error);
    }).finally(() => pending.delete(user.uid));
    pending.set(user.uid, promise);
    return promise;
  };
})();
