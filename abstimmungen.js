'use strict';

if (!firebase.apps.length) firebase.initializeApp(window.firebaseConfig);
const pollAuth = firebase.auth();
const pollDb = firebase.firestore();
const pollTimestamp = firebase.firestore.Timestamp;
const serverTime = firebase.firestore.FieldValue.serverTimestamp;
const byId = id => document.getElementById(id);
const editor = byId('editor');
const questionList = byId('questions');
const scopeSelect = byId('scope');
const status = byId('status');
const pollList = byId('polls');
const organisationScope = '_organisation';
const maxQuestions = 4;
const questionTypes = [['boolean', 'Ja / Nein'], ['integer', 'Anzahl'], ['choice', 'Auswahlliste']];
const dateFormatter = new Intl.DateTimeFormat('de-DE', {dateStyle: 'medium', timeStyle: 'short'});

let group;
let scopes;
let userId;
let viewVersion = 0;
let authVersion = 0;
let creating = false;

function element(tag, label, props = {}) {
  const node = Object.assign(document.createElement(tag), props);
  if (label !== undefined) node.textContent = label;
  return node;
}

function field(label, input) {
  const wrapper = element('label', label);
  wrapper.append(input);
  return wrapper;
}

function select(options) {
  const input = element('select');
  for (const [value, label] of options) input.add(new Option(label, value));
  return input;
}

function action(label, handler, secondary = false) {
  const button = element('button', label, {type: 'button', className: secondary ? 'ghost' : ''});
  button.onclick = handler;
  return button;
}

function collection() {
  return pollDb.collection('abstimmungen').doc(group)
    .collection('bereiche').doc(scopeSelect.value).collection('umfragen');
}

function mayManage() {
  return scopes.get(scopeSelect.value).admin;
}

function open(poll) {
  return !poll.closed && (!poll.deadline || poll.deadline.toMillis() > Date.now());
}

function optionPairs(question) {
  return question.type === 'boolean'
    ? [['yes', 'Ja'], ['no', 'Nein']]
    : question.options.map(value => [value, value]);
}

function answersFor(poll) {
  return Object.entries(poll.questions).sort(([a], [b]) => a.localeCompare(b));
}

function resetEditor() {
  editor.hidden = true;
  editor.reset();
  questionList.replaceChildren();
  byId('editorStatus').textContent = '';
}

function questionOptions(text) {
  return [...new Set(text.split('\n').map(option => option.trim()).filter(Boolean))];
}

function updateConditions() {
  const first = questionList.firstElementChild;
  if (!first) return;
  const type = first.querySelector('.question-type').value;
  const options = type === 'integer' ? [] : optionPairs({
    type,
    options: questionOptions(first.querySelector('.question-options').value)
  });
  for (const [index, row] of [...questionList.children].entries()) {
    row.querySelector('legend').textContent = 'Frage ' + (index + 1);
    const condition = row.querySelector('.condition');
    if (!condition) continue;
    const previous = condition.value;
    condition.replaceChildren(new Option('Immer anzeigen', ''));
    for (const [value, label] of options) condition.add(new Option('Frage 1 → ' + label, value));
    condition.value = options.some(([value]) => value === previous) ? previous : '';
    condition.closest('label').hidden = !options.length;
  }
  byId('addQuestion').disabled = questionList.children.length >= maxQuestions;
}

function addQuestion() {
  if (questionList.children.length >= maxQuestions) return;
  const first = !questionList.children.length;
  const row = element('fieldset');
  const prompt = element('input', undefined, {maxLength: 160, required: true, className: 'question-text'});
  const type = select(questionTypes);
  type.className = 'question-type';
  const options = element('textarea', undefined, {rows: 3, maxLength: 650, className: 'question-options'});
  const optionsField = field('Antwortmöglichkeiten (eine pro Zeile, 2–10)', options);
  optionsField.hidden = true;
  row.append(element('legend'), field('Fragetext', prompt), field('Antworttyp', type), optionsField);
  type.onchange = () => {
    optionsField.hidden = type.value !== 'choice';
    options.required = type.value === 'choice';
    updateConditions();
  };
  options.oninput = updateConditions;
  if (!first) {
    row.append(field('Sichtbarkeit', element('select', undefined, {className: 'condition'})),
      action('Frage entfernen', () => { row.remove(); updateConditions(); }, true));
  }
  questionList.append(row);
  updateConditions();
  prompt.focus();
}

byId('new').onclick = () => {
  resetEditor();
  editor.hidden = false;
  addQuestion();
  byId('title').focus();
};
byId('cancel').onclick = resetEditor;
byId('addQuestion').onclick = addQuestion;

editor.onsubmit = async event => {
  event.preventDefault();
  if (creating || !mayManage()) return;
  const message = byId('editorStatus');
  const submit = editor.querySelector('[type=submit]');
  const version = viewVersion;
  try {
    const title = byId('title').value.trim();
    if (!title) throw Error('Bitte gib einen Titel ein.');
    const deadlineValue = byId('deadline').value;
    const date = deadlineValue ? new Date(deadlineValue) : null;
    if (date && !(date.getTime() > Date.now())) throw Error('Die Antwortfrist muss in der Zukunft liegen.');
    const questions = {};
    for (const [index, row] of [...questionList.children].entries()) {
      const text = row.querySelector('.question-text').value.trim();
      const type = row.querySelector('.question-type').value;
      const options = type === 'choice' ? questionOptions(row.querySelector('.question-options').value) : [];
      if (!text) throw Error('Bitte gib für jede Frage einen Fragetext ein.');
      if (type === 'choice' && (options.length < 2 || options.length > 10 || options.some(value => value.length > 60))) {
        throw Error('Eine Auswahlliste braucht 2 bis 10 unterschiedliche Optionen mit je höchstens 60 Zeichen.');
      }
      questions['q' + (index + 1)] = {text, type, options, when: row.querySelector('.condition')?.value || ''};
    }
    creating = true;
    const controls = [...editor.querySelectorAll('button, input, select, textarea')].filter(control => !control.disabled);
    controls.forEach(control => { control.disabled = true; });
    message.textContent = 'Wird veröffentlicht …';
    try {
      await collection().add({
        title, description: byId('description').value.trim(), questions, closed: false,
        deadline: date ? pollTimestamp.fromDate(date) : null, createdAt: serverTime()
      });
    } finally {
      controls.forEach(control => { control.disabled = false; });
    }
    if (version === viewVersion) await load();
  } catch (error) {
    if (version === viewVersion) message.textContent = error.message || 'Die Abstimmung konnte nicht gespeichert werden.';
  } finally {
    creating = false;
    submit.disabled = false;
  }
};

function renderResults(target, poll, documents) {
  const responses = documents.map(doc => doc.data().answers);
  target.replaceChildren(element('h3', 'Auswertung'), element('p', responses.length + ' abgegebene Antworten'));
  const questions = answersFor(poll);
  for (const [id, question] of questions) {
    const values = responses.map(answer => answer[id]);
    const list = element('ul');
    target.append(element('strong', question.text), list);
    if (question.type !== 'integer') {
      for (const [value, label] of optionPairs(question)) {
        list.append(element('li', label + ' · ' + values.filter(answer => answer === value).length));
      }
      continue;
    }
    const numbers = values.filter(Number.isInteger);
    list.append(element('li', 'Summe · ' + numbers.reduce((sum, value) => sum + value, 0) + ' (' + numbers.length + ' Angaben)'));
    for (const [otherId, other] of questions) {
      if (other.type !== 'choice' || other.when !== question.when) continue;
      for (const [value, label] of optionPairs(other)) {
        const matching = responses.filter(answer => answer[otherId] === value && Number.isInteger(answer[id]));
        if (matching.length) {
          const sum = matching.reduce((total, answer) => total + answer[id], 0);
          list.append(element('li', other.text + ' · ' + label + ' · ' + sum));
        }
      }
    }
  }
}

function responseForm(ref, poll, saved, uid, version) {
  const form = element('form', undefined, {className: 'stack'});
  const entries = new Map();
  for (const [id, question] of answersFor(poll)) {
    const input = question.type === 'integer'
      ? element('input', undefined, {type: 'number', min: '0', max: '999', step: '1', inputMode: 'numeric'})
      : select([['', 'Bitte auswählen'], ...optionPairs(question)]);
    input.value = saved?.[id] ?? '';
    const wrapper = field(question.text, input);
    entries.set(id, {input, wrapper, question});
    form.append(wrapper);
  }

  const submit = element('button', 'Antwort speichern', {type: 'submit'});
  const message = element('p', saved ? 'Deine Antwort ist gespeichert.' : '', {className: 'hint'});
  message.setAttribute('role', 'status');
  const update = () => {
    const isOpen = open(poll);
    const trigger = entries.get('q1').input.value;
    for (const {input, wrapper, question} of entries.values()) {
      wrapper.hidden = Boolean(question.when && question.when !== trigger);
      input.disabled = wrapper.hidden || !isOpen;
      input.required = !input.disabled;
    }
    submit.hidden = !isOpen;
  };
  entries.get('q1').input.addEventListener('change', update);
  update();
  form.append(element('div', undefined, {className: 'actions'}), message);
  form.querySelector('.actions').append(submit);

  form.onsubmit = async event => {
    event.preventDefault();
    if (version !== viewVersion || submit.disabled) return;
    if (!open(poll)) {
      message.textContent = 'Die Antwortfrist ist abgelaufen.';
      update();
      return;
    }
    const answers = {};
    for (const [id, {input, wrapper, question}] of entries) {
      if (!wrapper.hidden) answers[id] = question.type === 'integer' ? input.valueAsNumber : input.value;
    }
    submit.disabled = true;
    message.textContent = 'Antwort wird gespeichert …';
    try {
      await ref.collection('antworten').doc(uid).set({answers, updatedAt: serverTime()});
      message.textContent = 'Deine Antwort ist gespeichert.';
    } catch (error) {
      message.textContent = error.code === 'permission-denied'
        ? 'Die Antwort konnte nicht gespeichert werden. Die Abstimmung ist möglicherweise bereits beendet.'
        : 'Die Antwort konnte nicht gespeichert werden. Bitte versuche es erneut.';
    } finally {
      submit.disabled = false;
      update();
    }
  };
  return form;
}

function renderPoll(doc, saved, version, uid) {
  const poll = doc.data();
  const card = element('article', undefined, {className: 'card stack'});
  const scopeAdmin = mayManage();
  const isOpen = open(poll);
  const state = isOpen ? 'Offen' : 'Beendet';
  const date = poll.deadline ? ' · Antwortfrist ' + dateFormatter.format(poll.deadline.toDate()) : '';
  card.append(element('h2', poll.title), element('p', state + date, {className: 'hint'}));
  if (poll.description) card.append(element('p', poll.description, {className: 'description'}));
  if (isOpen || saved) card.append(responseForm(doc.ref, poll, saved, uid, version));
  if (!scopeAdmin) return card;

  const results = element('section', undefined, {className: 'results', hidden: true});
  const resultButton = action('Auswertung laden', async () => {
    resultButton.disabled = true;
    results.hidden = false;
    results.textContent = 'Auswertung wird geladen …';
    try {
      const snapshot = await doc.ref.collection('antworten').get({source: 'server'});
      renderResults(results, poll, snapshot.docs);
      resultButton.textContent = 'Auswertung aktualisieren';
    } catch (error) {
      results.textContent = 'Die Auswertung konnte nicht geladen werden.';
    } finally {
      resultButton.disabled = false;
    }
  }, true);
  const actions = element('div', undefined, {className: 'actions'});
  actions.append(resultButton);
  if (isOpen) {
    const closeButton = action('Abstimmung beenden', async () => {
      if (!confirm('Abstimmung jetzt beenden? Danach können keine Antworten mehr geändert werden.')) return;
      closeButton.disabled = true;
      try {
        await doc.ref.update({closed: true});
        if (version === viewVersion) await load();
      } catch (error) {
        results.hidden = false;
        results.textContent = 'Die Abstimmung konnte nicht beendet werden.';
        closeButton.disabled = false;
      }
    }, true);
    actions.append(closeButton);
  }
  card.append(actions, results);
  return card;
}

async function load() {
  const version = ++viewVersion;
  const uid = userId;
  resetEditor();
  pollList.replaceChildren();
  byId('new').hidden = true;
  status.textContent = 'Abstimmungen werden geladen …';
  try {
    const snapshot = await collection().orderBy('createdAt', 'desc').get({source: 'server'});
    if (version !== viewVersion) return;
    status.textContent = snapshot.empty ? 'In diesem Bereich gibt es noch keine Abstimmungen.' : '';
    byId('new').hidden = !mayManage();
    for (const doc of snapshot.docs) {
      const placeholder = element('p', 'Antwort wird geladen …', {className: 'card hint'});
      pollList.append(placeholder);
      doc.ref.collection('antworten').doc(uid).get({source: 'server'}).then(response => {
        if (version === viewVersion) placeholder.replaceWith(renderPoll(doc, response.data()?.answers, version, uid));
      }).catch(() => {
        if (version === viewVersion) placeholder.textContent = 'Die Abstimmung „' + doc.data().title + '“ konnte nicht geöffnet werden.';
      });
    }
  } catch (error) {
    if (version === viewVersion) status.textContent = 'Abstimmungen konnten nicht geladen werden. Bitte lade die Seite erneut.';
  }
}

async function resolveScopes(uid, organisation) {
  const [profile, membership, groupDoc] = await Promise.all([
    pollDb.collection('rollen').doc(uid).get(),
    pollDb.collection('mitgliedschaften').doc(uid).collection('organisationen').doc(organisation).get(),
    pollDb.collection('Schulen').doc('MASTER').collection('gruppen').doc(organisation).get()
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

scopeSelect.onchange = load;
pollAuth.onAuthStateChanged(async user => {
  const version = ++authVersion;
  ++viewVersion;
  pollList.replaceChildren();
  resetEditor();
  byId('toolbar').hidden = true;
  if (!user) {
    location.replace('index.html');
    return;
  }
  const organisation = sessionStorage.getItem('activeOrganisation');
  try {
    if (!organisation || organisation === 'MASTER' || organisation.includes('/')) {
      throw Error('Wähle auf der Hauptseite zuerst eine Organisation aus.');
    }
    const availableScopes = await resolveScopes(user.uid, organisation);
    if (version !== authVersion) return;
    group = organisation;
    userId = user.uid;
    scopes = availableScopes;
    scopeSelect.replaceChildren();
    for (const [id, scope] of scopes) scopeSelect.add(new Option(scope.label, id));
    byId('organisation').textContent = organisation;
    byId('toolbar').hidden = false;
    await load();
  } catch (error) {
    if (version === authVersion) status.textContent = error.message || 'Die Organisation konnte nicht geladen werden.';
  }
});
