'use strict';

if (!firebase.apps.length) firebase.initializeApp(window.firebaseConfig);
const db = firebase.firestore();
const auth = firebase.auth();
const organisationScope = '_organisation';
const byId = id => document.getElementById(id);
const scopeSelect = byId('scope');
const form = byId('reportForm');
const types = {defekt: 'Defekt', verbraucht: 'Verbraucht / aufgebraucht', fehlt: 'Fehlt'};
const states = {open: 'Offen', inProgress: 'In Bearbeitung', resolved: 'Erledigt'};
let group;
let scopes;
let uid;
let viewVersion = 0;
let authVersion = 0;
let submitting = false;

function el(tag, text, props = {}) {
  const node = Object.assign(document.createElement(tag), props);
  if (text !== undefined) node.textContent = text;
  return node;
}

function field(label, input) {
  const wrapper = el('label', label);
  wrapper.append(input);
  return wrapper;
}

function collection() {
  return db.collection('maengelmelder').doc(group).collection('bereiche')
    .doc(scopeSelect.value).collection('meldungen');
}

function mayManage() {
  return scopes?.get(scopeSelect.value)?.admin === true;
}

function timestampLabel(value) {
  return value?.toDate()?.toLocaleString('de-DE') || '–';
}

function renderReport(doc, manage) {
  const data = doc.data();
  const version = viewVersion;
  const card = el('article', undefined, {className: 'card stack'});
  const title = el('div', undefined, {className: 'row'});
  title.append(el('h3', data.item), el('span', states[data.status], {className: 'state ' + data.status}));
  card.append(title, el('p', types[data.type] + (data.quantity ? ' · ' + data.quantity + ' Stück' : '')),
    el('p', (manage ? data.reporterName + ' · ' : '') + timestampLabel(data.createdAt), {className: 'hint'}));
  if (data.place) card.append(el('p', 'Ort / Lagerplatz: ' + data.place));
  if (data.description) card.append(el('p', data.description, {className: 'description'}));
  if (data.adminNote) card.append(el('p', 'Rückmeldung: ' + data.adminNote, {className: 'description'}));
  if (data.resolvedAt) card.append(el('p', 'Erledigt am ' + timestampLabel(data.resolvedAt), {className: 'hint'}));
  if (!manage) return card;
  const editor = el('form', undefined, {className: 'stack'});
  const status = el('select');
  for (const [value, label] of Object.entries(states)) status.add(new Option(label, value));
  status.value = data.status;
  const note = el('textarea', undefined, {rows: 2, maxLength: 1200, value: data.adminNote || ''});
  const save = el('button', 'Bearbeitung speichern', {type: 'submit'});
  const feedback = el('p', '', {className: 'hint'});
  feedback.setAttribute('role', 'status');
  editor.append(field('Bearbeitungsstatus', status), field('Rückmeldung / Maßnahme', note), save, feedback);
  editor.onsubmit = async event => {
    event.preventDefault();
    if (save.disabled || version !== viewVersion) return;
    const nextStatus = status.value;
    const nextNote = note.value.trim();
    save.disabled = true;
    status.disabled = true;
    note.disabled = true;
    try {
      await db.runTransaction(async transaction => {
        const latest = await transaction.get(doc.ref);
        if (!latest.exists || latest.data().status !== data.status || latest.data().adminNote !== data.adminNote) {
          throw Error('Meldung wurde zwischenzeitlich geändert. Bitte aktualisieren.');
        }
        const patch = {status: nextStatus, adminNote: nextNote,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp()};
        if (nextStatus !== data.status) {
          patch.resolvedAt = nextStatus === 'resolved' ? firebase.firestore.FieldValue.serverTimestamp() : null;
        }
        transaction.update(doc.ref, patch);
      });
      if (version === viewVersion) await loadReports();
    } catch (error) {
      feedback.textContent = 'Speichern fehlgeschlagen: ' + (error.message || error.code);
      save.disabled = false;
      status.disabled = false;
      note.disabled = false;
    }
  };
  card.append(editor);
  return card;
}

async function loadReports() {
  const version = ++viewVersion;
  const manage = mayManage();
  const scope = scopeSelect.value;
  byId('reports').hidden = true;
  byId('openReports').replaceChildren();
  byId('closedReports').replaceChildren();
  byId('status').textContent = 'Meldungen werden geladen …';
  try {
    const ref = collection();
    const snapshot = await (manage ? ref : ref.where('reporterUid', '==', uid)).get({source: 'server'});
    if (version !== viewVersion || scope !== scopeSelect.value) return;
    const docs = snapshot.docs.sort((a, b) => b.data().createdAt.toMillis() - a.data().createdAt.toMillis());
    const open = docs.filter(doc => doc.data().status !== 'resolved');
    const closed = docs.filter(doc => doc.data().status === 'resolved');
    byId('reportHeading').textContent = manage ? 'Meldungen verwalten' : 'Meine Meldungen';
    byId('openReports').replaceChildren(...open.map(doc => renderReport(doc, manage)));
    if (!open.length) byId('openReports').append(el('p', 'Keine offenen Meldungen.'));
    byId('closedReports').replaceChildren(...closed.map(doc => renderReport(doc, manage)));
    if (!closed.length) byId('closedReports').append(el('p', 'Keine erledigten Meldungen.'));
    byId('archiveTitle').textContent = 'Erledigte Meldungen (' + closed.length + ')';
    byId('status').textContent = open.length + ' offene Meldung(en)';
    byId('reports').hidden = false;
  } catch (error) {
    if (version === viewVersion) byId('status').textContent = 'Meldungen konnten nicht geladen werden: ' + (error.code || error.message);
  }
}

form.onsubmit = async event => {
  event.preventDefault();
  if (submitting || !scopes?.has(scopeSelect.value)) return;
  const item = byId('item').value.trim();
  if (!item) {
    byId('submitStatus').textContent = 'Bitte gib die betroffene Ausrüstung an.';
    return;
  }
  const version = viewVersion;
  const ref = collection();
  const reporterUid = uid;
  const inputQuantity = byId('quantity');
  const quantity = inputQuantity.value === '' ? null : inputQuantity.valueAsNumber;
  const data = {item, type: byId('type').value, quantity, place: byId('place').value.trim(),
    description: byId('description').value.trim(), reporterUid, status: 'open'};
  submitting = true;
  byId('submitReport').disabled = true;
  const controls = [...form.querySelectorAll('input, select, textarea')];
  controls.forEach(control => { control.disabled = true; });
  try {
    const profile = await db.collection('rollen').doc(reporterUid).get({source: 'server'});
    const name = profile.data()?.anzeigename;
    data.reporterName = typeof name === 'string' && name.length > 0 && name.length <= 80 ? name : 'Mitglied';
    if (version !== viewVersion || reporterUid !== auth.currentUser?.uid) return;
    await ref.add({...data, createdAt: firebase.firestore.FieldValue.serverTimestamp()});
    if (version === viewVersion) {
      form.reset();
      byId('submitStatus').textContent = 'Mangel wurde gemeldet.';
      await loadReports();
    }
  } catch (error) {
    if (version === viewVersion) byId('submitStatus').textContent = 'Meldung konnte nicht gespeichert werden: ' + (error.code || error.message);
  } finally {
    submitting = false;
    byId('submitReport').disabled = false;
    controls.forEach(control => { control.disabled = false; });
  }
};

async function resolveScopes(uid, organisation) {
  const [profile, membership, groupDoc] = await Promise.all([
    db.collection('rollen').doc(uid).get(),
    db.collection('mitgliedschaften').doc(uid).collection('organisationen').doc(organisation).get(),
    db.collection('Schulen').doc('MASTER').collection('gruppen').doc(organisation).get()
  ]);
  if (!groupDoc.exists) throw Error('Diese Organisation ist nicht verfügbar.');
  const p = profile.data();
  const m = membership.data();
  const master = p?.school === 'MASTER' && p.role === 'admin';
  const groupMember = m?.scope === 'gruppe' && m.school === organisation;
  const siteMember = m?.scope === 'standort';
  const admin = master || ['admin', 'si-fu'].includes(m?.role);
  const rawSites = groupDoc.data().School;
  const sites = (Array.isArray(rawSites) ? rawSites : [rawSites]).filter(site => typeof site === 'string' && site && site !== organisationScope);
  if (!(master || groupMember || (siteMember && sites.includes(m.school)))) {
    throw Error('Du hast keine Mitgliedschaft für diese Organisation.');
  }

  const result = new Map([[organisationScope, {label: 'Gesamte Organisation', admin: master || (groupMember && admin)}]]);
  for (const site of sites) {
    if (master || groupMember || m.school === site) result.set(site, {label: site, admin});
  }
  return result;
}

byId('refresh').onclick = loadReports;
scopeSelect.onchange = () => {
  byId('archive').open = false;
  form.reset();
  byId('submitStatus').textContent = '';
  loadReports();
};
auth.onAuthStateChanged(async user => {
  const version = ++authVersion;
  ++viewVersion;
  scopes = null;
  form.hidden = true;
  byId('toolbar').hidden = true;
  byId('reports').hidden = true;
  if (!user) {
    location.replace('index.html');
    return;
  }
  try {
    const organisation = sessionStorage.getItem('activeOrganisation');
    if (!organisation || organisation === 'MASTER' || organisation.includes('/')) throw Error('Bitte wähle auf der Hauptseite eine Organisation aus.');
    const available = await resolveScopes(user.uid, organisation);
    if (version !== authVersion) return;
    group = organisation;
    uid = user.uid;
    scopes = available;
    scopeSelect.replaceChildren();
    for (const [id, scope] of scopes) scopeSelect.add(new Option(scope.label, id));
    const active = sessionStorage.getItem('activeSchool');
    const matching = [...scopes.keys()].find(id => id.toLowerCase() === active?.toLowerCase());
    if (matching) scopeSelect.value = matching;
    byId('organisation').textContent = organisation;
    byId('toolbar').hidden = false;
    form.hidden = false;
    await loadReports();
  } catch (error) {
    if (version === authVersion) byId('status').textContent = error.message || 'Mängelmelder konnte nicht gestartet werden.';
  }
});
