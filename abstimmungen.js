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
const questionTypes = [['boolean', 'Ja / Nein'], ['integer', 'Anzahl'], ['choice', 'Auswahlliste'], ['text', 'Freitext']];
const maxAnswerText = 500;
const dateFormatter = new Intl.DateTimeFormat('de-DE', {dateStyle: 'medium', timeStyle: 'short'});

let group;
let scopes;
let userId;
let viewVersion = 0;
let authVersion = 0;
let saving = false;
let editing = null;
let nextDraftQuestionId = 0;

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
  return !poll.deleting && !poll.closed && (!poll.deadline || poll.deadline.toMillis() > Date.now());
}

const deadlineTimers = new Set();

function clearDeadlineTimers() {
  for (const timer of deadlineTimers) clearTimeout(timer);
  deadlineTimers.clear();
}

function watchDeadline(deadline, onExpire) {
  function check() {
    const remaining = deadline.toMillis() - Date.now();
    if (remaining <= 0) {
      onExpire();
      return;
    }
    const timer = setTimeout(() => {
      deadlineTimers.delete(timer);
      check();
    }, Math.min(remaining, 2147483647));
    deadlineTimers.add(timer);
  }
  check();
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
  editing = null;
  editor.hidden = true;
  byId('editorHeading').textContent = 'Neue Abstimmung';
  byId('submitPoll').textContent = 'Veröffentlichen';
  byId('editHint').hidden = true;
  byId('visibilityField').hidden = false;
  byId('addQuestion').hidden = false;
  editor.reset();
  questionList.replaceChildren();
  byId('editorStatus').textContent = '';
}

function questionOptions(text) {
  return [...new Set(text.split('\n').map(option => option.trim()).filter(Boolean))];
}

function updateConditions() {
  const sources = [];
  for (const [index, row] of [...questionList.children].entries()) {
    row.querySelector('legend').textContent = 'Frage ' + (index + 1);
    const condition = row.querySelector('.condition');
    if (condition) {
      const previous = condition.value;
      condition.replaceChildren(new Option('Immer anzeigen', ''));
      for (const [value, label] of sources) condition.add(new Option(label, value));
      condition.value = sources.some(([value]) => value === previous) ? previous : '';
      condition.closest('label').hidden = !sources.length;
    }
    const type = row.querySelector('.question-type').value;
    if (type === 'boolean' || type === 'choice') {
      const options = questionOptions(row.querySelector('.question-options').value);
      for (const [value, label] of optionPairs({type, options})) {
        sources.push([
          JSON.stringify([row.dataset.draftQuestionId, value]),
          'Frage ' + (index + 1) + ' → ' + label
        ]);
      }
    }
  }
  byId('addQuestion').disabled = questionList.children.length >= maxQuestions;
}

function addQuestion() {
  if (questionList.children.length >= maxQuestions) return;
  const first = !questionList.children.length;
  const row = element('fieldset');
  row.dataset.draftQuestionId = String(++nextDraftQuestionId);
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

function editPoll(doc) {
  if (saving) return;
  resetEditor();
  const poll = doc.data();
  byId('title').value = poll.title;
  byId('description').value = poll.description;
  if (poll.deadline) {
    const date = poll.deadline.toDate();
    const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
    byId('deadline').value = localDate.toISOString().slice(0, 16);
  }
  editing = {ref: doc.ref, initialDeadline: byId('deadline').value};
  for (const [id, question] of answersFor(poll)) {
    const input = element('input', undefined, {maxLength: 160, required: true, value: question.text});
    input.dataset.questionId = id;
    questionList.append(field('Frage ' + id.slice(1), input));
  }
  byId('editorHeading').textContent = 'Abstimmung bearbeiten';
  byId('submitPoll').textContent = 'Änderungen speichern';
  byId('editHint').hidden = false;
  byId('visibilityField').hidden = true;
  byId('addQuestion').hidden = true;
  editor.hidden = false;
  byId('title').focus();
}

byId('new').onclick = () => {
  if (saving) return;
  resetEditor();
  editor.hidden = false;
  addQuestion();
  byId('title').focus();
};
byId('cancel').onclick = resetEditor;
byId('addQuestion').onclick = addQuestion;

editor.onsubmit = async event => {
  event.preventDefault();
  if (saving || !mayManage()) return;
  const message = byId('editorStatus');
  const submit = editor.querySelector('[type=submit]');
  const version = viewVersion;
  const target = editing;
  try {
    const title = byId('title').value.trim();
    if (!title) throw Error('Bitte gib einen Titel ein.');
    const deadlineValue = byId('deadline').value;
    const date = deadlineValue ? new Date(deadlineValue) : null;
    const deadlineChanged = !target || deadlineValue !== target.initialDeadline;
    if (deadlineChanged && date && !(date.getTime() > Date.now())) {
      throw Error('Eine neue Antwortfrist muss in der Zukunft liegen.');
    }
    const data = {title, description: byId('description').value.trim()};
    if (deadlineChanged) data.deadline = date ? pollTimestamp.fromDate(date) : null;
    if (target) {
      for (const input of questionList.querySelectorAll('[data-question-id]')) {
        const text = input.value.trim();
        if (!text) throw Error('Bitte gib für jede Frage einen Fragetext ein.');
        data['questions.' + input.dataset.questionId + '.text'] = text;
      }
    } else {
      data.questions = readNewQuestions();
      data.visibility = byId('visibility').value;
    }
    saving = true;
    const controls = [...editor.querySelectorAll('button, input, select, textarea')].filter(control => !control.disabled);
    controls.forEach(control => { control.disabled = true; });
    message.textContent = 'Wird gespeichert …';
    try {
      if (target) await target.ref.update(data);
      else await collection().add({...data, closed: false, createdAt: serverTime()});
    } finally {
      controls.forEach(control => { control.disabled = false; });
    }
    if (version === viewVersion) await load();
  } catch (error) {
    if (version === viewVersion) message.textContent = error.message || 'Die Abstimmung konnte nicht gespeichert werden.';
  } finally {
    saving = false;
    submit.disabled = false;
  }
};

function readNewQuestions() {
  const questions = {};
  const rows = [...questionList.children];
  const keys = new Map(rows.map((row, index) => [row.dataset.draftQuestionId, 'q' + (index + 1)]));
  for (const row of rows) {
    const text = row.querySelector('.question-text').value.trim();
    const type = row.querySelector('.question-type').value;
    const options = type === 'choice' ? questionOptions(row.querySelector('.question-options').value) : [];
    if (!text) throw Error('Bitte gib für jede Frage einen Fragetext ein.');
    if (type === 'choice' && (options.length < 2 || options.length > 10 || options.some(value => value.length > 60))) {
      throw Error('Eine Auswahlliste braucht 2 bis 10 unterschiedliche Optionen mit je höchstens 60 Zeichen.');
    }
    const condition = row.querySelector('.condition')?.value;
    const question = {text, type, options, when: ''};
    if (condition) {
      const [source, answer] = JSON.parse(condition);
      question.when = answer;
      question.whenQuestion = keys.get(source);
    }
    questions[keys.get(row.dataset.draftQuestionId)] = question;
  }
  return questions;
}

function renderResults(target, poll, documents) {
  const submitted = documents.map(doc => doc.data());
  const responses = submitted.map(response => response.answers);
  target.replaceChildren(element('h3', 'Auswertung'), element('p', responses.length + ' abgegebene Antworten'));
  const questions = answersFor(poll);
  for (const [id, question] of questions) {
    const values = responses.map(answer => answer[id]);
    const list = element('ul');
    target.append(element('strong', question.text), list);
    if (question.type === 'text') {
      const texts = values.filter(value => typeof value === 'string');
      list.append(element('li', texts.length + ' Textantworten'));
      if (poll.visibility !== 'public') {
        const counts = new Map();
        for (const text of texts) counts.set(text, (counts.get(text) || 0) + 1);
        for (const [text, count] of [...counts].sort(([a], [b]) => a.localeCompare(b, 'de'))) {
          list.append(element('li', count > 1 ? text + ' (' + count + '×)' : text,
            {className: 'response-text'}));
        }
      }
      continue;
    }
    if (question.type !== 'integer') {
      for (const [value, label] of optionPairs(question)) {
        list.append(element('li', label + ' · ' + values.filter(answer => answer === value).length));
      }
      continue;
    }
    const numbers = values.filter(Number.isInteger);
    list.append(element('li', 'Summe · ' + numbers.reduce((sum, value) => sum + value, 0) + ' (' + numbers.length + ' Angaben)'));
    for (const [otherId, other] of questions) {
      if (other.type !== 'choice' || other.when !== question.when
        || (other.when && triggerQuestion(other) !== triggerQuestion(question))) continue;
      for (const [value, label] of optionPairs(other)) {
        const matching = responses.filter(answer => answer[otherId] === value && Number.isInteger(answer[id]));
        if (matching.length) {
          const sum = matching.reduce((total, answer) => total + answer[id], 0);
          list.append(element('li', other.text + ' · ' + label + ' · ' + sum));
        }
      }
    }
  }
  if (poll.visibility === 'public' && submitted.length) {
    const table = element('table');
    const header = element('tr');
    header.append(element('th', 'Mitglied', {scope: 'col'}));
    for (const [, question] of questions) header.append(element('th', question.text, {scope: 'col'}));
    const head = element('thead');
    head.append(header);
    const body = element('tbody');
    for (const {displayName, answers} of submitted.sort((a, b) =>
      (a.displayName || 'Mitglied').localeCompare(b.displayName || 'Mitglied', 'de'))) {
      const row = element('tr');
      row.append(element('th', displayName || 'Mitglied', {scope: 'row'}));
      for (const [id, question] of questions) {
        const value = answers[id];
        const text = question.type === 'boolean'
          ? optionPairs(question).find(([option]) => option === value)?.[1]
          : value;
        row.append(element('td', String(text ?? '–'), {className: question.type === 'text' ? 'response-text' : ''}));
      }
      body.append(row);
    }
    table.append(element('caption', 'Antworten der Teilnehmer'), head, body);
    const wrapper = element('div', undefined, {className: 'response-table'});
    wrapper.append(table);
    target.append(wrapper);
  }
}

function triggerQuestion(question) {
  return question.whenQuestion || 'q1';
}

function visibleAnswers(entries, readValue) {
  const values = {};
  for (const [id, question] of entries) {
    if (!question.when || values[triggerQuestion(question)] === question.when) {
      values[id] = readValue(id);
    }
  }
  return values;
}

function responseForm(ref, poll, saved, uid, version) {
  const form = element('form', undefined, {className: 'stack'});
  const entries = new Map();
  for (const [id, question] of answersFor(poll)) {
    let input;
    switch (question.type) {
      case 'integer':
        input = element('input', undefined, {type: 'number', min: '0', max: '999', step: '1', inputMode: 'numeric'});
        break;
      case 'text':
        input = element('textarea', undefined, {rows: 3, maxLength: maxAnswerText});
        input.addEventListener('input', () => input.setCustomValidity(''));
        break;
      default:
        input = select([['', 'Bitte auswählen'], ...optionPairs(question)]);
    }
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
    const visible = visibleAnswers(answersFor(poll), id => entries.get(id).input.value);
    for (const [id, {input, wrapper}] of entries) {
      wrapper.hidden = !(id in visible);
      if (wrapper.hidden) input.value = '';
      input.disabled = wrapper.hidden || !isOpen;
      input.required = !input.disabled;
    }
    submit.hidden = !isOpen;
  };
  form.addEventListener('change', update);
  update();
  form.append(element('div', undefined, {className: 'actions'}), message);
  form.querySelector('.actions').append(submit);

  form.onsubmit = async event => {
    event.preventDefault();
    if (version !== viewVersion || submit.disabled) return;
    update();
    if (!open(poll)) {
      message.textContent = 'Die Antwortfrist ist abgelaufen.';
      return;
    }
    for (const {input, wrapper, question} of entries.values()) {
      if (question.type === 'text') {
        input.setCustomValidity(!wrapper.hidden && !input.value.trim() ? 'Bitte gib eine Antwort ein.' : '');
      }
    }
    if (!form.reportValidity()) return;
    const answers = visibleAnswers(answersFor(poll), id => {
      const {input, question} = entries.get(id);
      if (question.type === 'integer') return input.valueAsNumber;
      return question.type === 'text' ? input.value.trim() : input.value;
    });
    submit.disabled = true;
    message.textContent = 'Antwort wird gespeichert …';
    try {
      const response = {answers, updatedAt: serverTime()};
      if (poll.visibility === 'public') {
        const profile = await pollDb.collection('rollen').doc(uid).get({source: 'server'});
        const name = profile.data()?.anzeigename;
        response.displayName = typeof name === 'string' && name.length > 0 && name.length <= 80 ? name : 'Mitglied';
      }
      if (version !== viewVersion || pollAuth.currentUser?.uid !== uid) return;
      if (!open(poll)) {
        message.textContent = 'Die Antwortfrist ist abgelaufen. Deine Änderungen wurden nicht gespeichert.';
        return;
      }
      await ref.collection('antworten').doc(uid).set(response);
      message.textContent = 'Deine Antwort ist gespeichert.';
    } catch (error) {
      if (!open(poll)) {
        message.textContent = 'Die Antwortfrist ist abgelaufen. Deine Änderungen wurden nicht gespeichert.';
      } else {
        message.textContent = error.code === 'permission-denied'
          ? 'Die Antwort konnte nicht gespeichert werden. Die Abstimmung ist möglicherweise bereits beendet.'
          : 'Die Antwort konnte nicht gespeichert werden. Bitte versuche es erneut.';
      }
    } finally {
      submit.disabled = false;
      update();
    }
  };
  return {form, update};
}

function deleteAction(doc, version, message) {
  const poll = doc.data();
  const button = action(poll.deleting ? 'Löschen fortsetzen' : 'Löschen', async () => {
    if (!poll.deleting && !confirm('„' + poll.title + '“ und alle dazugehörigen Antworten endgültig löschen?')) return;
    button.disabled = true;
    message.hidden = false;
    message.textContent = 'Abstimmung und Antworten werden gelöscht …';
    try {
      if (!poll.deleting) await doc.ref.update({deleting: true});
      const responses = doc.ref.collection('antworten');
      while (true) {
        const snapshot = await responses.limit(200).get({source: 'server'});
        const batch = pollDb.batch();
        for (const response of snapshot.docs) batch.delete(response.ref);
        if (snapshot.size < 200) batch.delete(doc.ref);
        await batch.commit();
        if (snapshot.size < 200) break;
      }
      if (version === viewVersion) await load();
    } catch (error) {
      message.textContent = 'Das Löschen konnte nicht abgeschlossen werden. Bitte versuche es erneut.';
      button.disabled = false;
    }
  }, true);
  return button;
}

function renderPoll(doc, saved, version, uid) {
  const poll = doc.data();
  const card = element('article', undefined, {className: 'card stack'});
  const scopeAdmin = mayManage();
  if (poll.deleting) {
    const message = element('p', 'Löschen wurde begonnen. Du kannst es hier fortsetzen.', {className: 'hint'});
    message.setAttribute('role', 'status');
    card.append(element('h2', poll.title), message);
    if (scopeAdmin) card.append(deleteAction(doc, version, message));
    return card;
  }
  const isOpen = open(poll);
  const ended = poll.closed ? 'Beendet' : 'Antwortfrist abgelaufen';
  const date = poll.deadline ? ' · Antwortfrist ' + dateFormatter.format(poll.deadline.toDate()) : '';
  const publicResults = poll.visibility === 'public';
  const visibility = publicResults ? 'Öffentliche Auswertung' : 'Anonyme Auswertung';
  const statusSuffix = date + ' · ' + visibility;
  const pollStatus = element('p', (isOpen ? 'Offen' : ended) + statusSuffix, {className: 'hint'});
  pollStatus.setAttribute('role', 'status');
  card.append(element('h2', poll.title), pollStatus);
  if (poll.description) card.append(element('p', poll.description, {className: 'description'}));
  const response = isOpen || saved ? responseForm(doc.ref, poll, saved, uid, version) : null;
  if (response) card.append(response.form);
  let closeButton;
  if (isOpen && poll.deadline) {
    watchDeadline(poll.deadline, () => {
      pollStatus.textContent = ended + statusSuffix;
      response?.update();
      if (closeButton) closeButton.hidden = true;
    });
  }
  if (!scopeAdmin && !publicResults) return card;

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
  const deleteStatus = element('p', undefined, {className: 'hint', hidden: true});
  deleteStatus.setAttribute('role', 'status');
  actions.append(resultButton);
  if (scopeAdmin) {
    actions.append(action('Bearbeiten', () => editPoll(doc), true), deleteAction(doc, version, deleteStatus));
  }
  if (scopeAdmin && isOpen) {
    closeButton = action('Abstimmung beenden', async () => {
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
  card.append(actions, deleteStatus, results);
  return card;
}

async function load() {
  const version = ++viewVersion;
  const uid = userId;
  resetEditor();
  clearDeadlineTimers();
  pollList.replaceChildren();
  byId('new').hidden = true;
  status.textContent = 'Abstimmungen werden geladen …';
  try {
    const snapshot = await collection().orderBy('createdAt', 'desc').get({source: 'server'});
    if (version !== viewVersion) return;
    const admin = mayManage();
    const visiblePolls = snapshot.docs.filter(doc => admin || !doc.data().deleting);
    status.textContent = visiblePolls.length ? '' : 'In diesem Bereich gibt es noch keine Abstimmungen.';
    byId('new').hidden = !admin;
    for (const doc of visiblePolls) {
      if (doc.data().deleting) {
        pollList.append(renderPoll(doc, null, version, uid));
        continue;
      }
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
  clearDeadlineTimers();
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
