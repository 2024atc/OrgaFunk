'use strict';

if (!firebase.apps.length) firebase.initializeApp(window.firebaseConfig);
const db = firebase.firestore();
const auth = firebase.auth();
const organisationScope = '_organisation';
const byId = id => document.getElementById(id);
const editor = byId('productEditor');
const variants = byId('variants');
const scopeSelect = byId('scope');
const maxVariants = 20;
const maxNoteLength = 200;
const maxImageLength = 160000;
const maxInputImageBytes = 20 * 1024 * 1024;
const supportedImageTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const newCategoryValue = '__new_category__';
const defaultCategories = ['Bekleidung', 'Zubehör'];
const euro = new Intl.NumberFormat('de-DE', {style: 'currency', currency: 'EUR'});

let group;
let scopes;
let userId;
let authVersion = 0;
let viewVersion = 0;
let products = new Map();
let cart = [];
let editing = null;
let saving = false;
let uploadedImage = '';
let imageVersion = 0;
let imageProcessing = false;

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

function action(label, click, secondary = false) {
  return el('button', label, {type: 'button', onclick: click, className: secondary ? 'ghost' : ''});
}

function collection() {
  return db.collection('vereinsshop').doc(group).collection('bereiche')
    .doc(scopeSelect.value).collection('artikel');
}

function mayManage() {
  return scopes?.get(scopeSelect.value)?.admin === true;
}

function price(cents) {
  return euro.format(cents / 100);
}

function delivery(variant, quantity) {
  if (variant.orderOnly) return 'Nur auf Bestellung · voraussichtlich ' + variant.delivery;
  const fromStock = Math.min(variant.stock, quantity);
  const toOrder = quantity - fromStock;
  const stockLabel = fromStock ? fromStock + ' auf Lager' : '';
  const orderLabel = toOrder ? toOrder + (toOrder === 1 ? ' muss' : ' müssen') + ' bestellt werden · voraussichtlich ' + variant.delivery : '';
  return [stockLabel, orderLabel].filter(Boolean).join(' · ');
}

function cartKey() {
  return JSON.stringify(['orgafunk-vereinsshop', userId, group, scopeSelect.value]);
}

function saveCart() {
  try {
    sessionStorage.setItem(cartKey(), JSON.stringify(cart));
  } catch (error) {
    return;
  }
}

function readCart() {
  try {
    const value = JSON.parse(sessionStorage.getItem(cartKey()));
    return Array.isArray(value) ? value.filter(line => typeof line?.productId === 'string'
      && typeof line.size === 'string' && Number.isInteger(line.quantity)
      && line.quantity >= 1 && line.quantity <= 999)
      .map(line => ({...line, note: typeof line.note === 'string' ? line.note.slice(0, maxNoteLength) : ''})) : [];
  } catch (error) {
    return [];
  }
}

function renderCart() {
  const list = byId('cartItems');
  list.replaceChildren();
  let total = 0;
  let removed = false;
  cart = cart.filter(line => {
    const product = products.get(line.productId)?.data;
    const variant = product?.variants.find(item => item.size === line.size);
    if (!product?.active || !variant) {
      removed = true;
      return false;
    }
    const cents = line.quantity * product.priceCents;
    total += cents;
    const item = el('li', undefined, {className: 'stack'});
    const amount = el('input', undefined, {type: 'number', min: '1', max: '999', step: '1',
      value: String(line.quantity), className: 'quantity'});
    amount.onchange = () => {
      if (!amount.checkValidity() || !amount.value) {
        amount.value = String(line.quantity);
        return;
      }
      line.quantity = amount.valueAsNumber;
      saveCart();
      renderCart();
    };
    item.append(el('strong', product.name + ' · ' + line.size));
    if (line.note) item.append(el('p', line.note));
    item.append(
      el('small', delivery(variant, line.quantity)),
      el('p', line.quantity + ' × ' + price(product.priceCents) + ' = ' + price(cents)),
      field('Menge', amount), action('Entfernen', () => {
        cart = cart.filter(other => other !== line);
        saveCart();
        renderCart();
      }, true));
    list.append(item);
    return true;
  });
  if (removed) saveCart();
  byId('cartMessage').textContent = removed ? 'Ausgeblendete oder entfernte Artikel wurden aus dem Warenkorb genommen.'
    : cart.length ? '' : 'Dein Warenkorb ist leer.';
  byId('cartTotal').textContent = 'Gesamtsumme ' + price(total);
}

function addToCart(productId, size, quantity, note = '') {
  const cleanNote = note.trim();
  const existing = cart.find(line => line.productId === productId && line.size === size && line.note === cleanNote);
  if ((existing?.quantity || 0) + quantity > 999) return false;
  if (existing) existing.quantity += quantity;
  else cart.push({productId, size, quantity, note: cleanNote});
  saveCart();
  renderCart();
  return true;
}

function renderProduct(product) {
  const {id, data} = product;
  const card = el('article', undefined, {className: 'card stack'});
  const image = productImage(data);
  if (image) card.append(el('img', undefined, {src: image, alt: '', loading: 'lazy', referrerPolicy: 'no-referrer'}));
  card.append(el('p', productCategory(data), {className: 'hint'}), el('h2', data.name), el('p', price(data.priceCents) + ' pro Stück'));
  if (data.description) card.append(el('p', data.description));
  if (!data.active) card.append(el('p', 'Im Shop ausgeblendet', {className: 'hint'}));
  if (data.active) {
    const form = el('form', undefined, {className: 'stack'});
    const size = el('select');
    for (const variant of data.variants) size.add(new Option(variant.size, variant.size));
    const quantity = el('input', undefined, {type: 'number', min: '1', max: '999', step: '1',
      value: '1', required: true, className: 'quantity'});
    const note = el('textarea', undefined, {rows: 2, maxLength: maxNoteLength});
    const stock = el('p', undefined, {className: 'hint'});
    const message = el('p', '', {className: 'hint'});
    message.setAttribute('role', 'status');
    const update = () => {
      const variant = data.variants.find(item => item.size === size.value);
      const count = quantity.checkValidity() ? quantity.valueAsNumber : 0;
      stock.textContent = variant.orderOnly ? delivery(variant, count)
        : variant.stock + ' verfügbar' + (count ? ' · ' + delivery(variant, count) : '');
    };
    size.onchange = update;
    quantity.oninput = update;
    update();
    form.onsubmit = event => {
      event.preventDefault();
      message.textContent = addToCart(id, size.value, quantity.valueAsNumber, data.noteLabel ? note.value : '')
        ? 'Zum Warenkorb hinzugefügt.'
        : 'Pro Größe sind höchstens 999 Stück im Warenkorb möglich.';
    };
    form.append(field('Größe', size), field('Menge', quantity), stock);
    if (data.noteLabel) form.append(field(data.noteLabel + ' (optional)', note));
    form.append(el('button', 'In den Warenkorb', {type: 'submit'}), message);
    card.append(form);
  }
  if (mayManage()) card.append(action('Artikel bearbeiten', () => openEditor(product), true));
  return card;
}

function addVariant(variant = {}) {
  if (variants.children.length >= maxVariants) return;
  const row = el('fieldset', undefined, {className: 'variant row'});
  const size = el('input', undefined, {className: 'size', value: variant.size || '', maxLength: 30, required: true});
  const mode = el('select', undefined, {className: 'stock-mode'});
  mode.add(new Option('Bestand führen', 'stock'));
  mode.add(new Option('Nur auf Bestellung', 'order'));
  mode.value = variant.orderOnly ? 'order' : 'stock';
  const stock = el('input', undefined, {className: 'stock', type: 'number', min: '0',
    max: '99999', step: '1', required: true, value: String(variant.stock ?? 0)});
  const lead = el('input', undefined, {className: 'lead', value: variant.delivery || '',
    maxLength: 60, required: true, placeholder: 'z. B. 2–3 Wochen'});
  const stockField = field('Bestand', stock);
  const updateMode = () => {
    stockField.hidden = mode.value === 'order';
    stock.disabled = stockField.hidden;
  };
  mode.onchange = updateMode;
  updateMode();
  row.append(el('legend', 'Größe und Bestand'), field('Größe (z. B. L oder Einheitsgröße)', size),
    field('Verfügbarkeit', mode), stockField, field('Lieferzeit bei Bestellung', lead),
    action('Größe entfernen', () => {
      if (variants.children.length > 1) row.remove();
      byId('addVariant').disabled = variants.children.length >= maxVariants;
    }, true));
  variants.append(row);
  byId('addVariant').disabled = variants.children.length >= maxVariants;
}

function productCategory(product) {
  return product.category || 'Bekleidung';
}

function categories() {
  return [...new Set([...defaultCategories, ...[...products.values()].map(item => productCategory(item.data))])]
    .sort((a, b) => a.localeCompare(b, 'de'));
}

function setCategoryOptions(select, firstLabel, firstValue) {
  select.replaceChildren(new Option(firstLabel, firstValue));
  for (const category of categories()) select.add(new Option(category, category));
}

function renderCatalog() {
  const filter = byId('categoryFilter').value;
  const items = [...products.values()].filter(item => !filter || productCategory(item.data) === filter);
  const catalog = byId('catalog');
  catalog.replaceChildren(...items.map(renderProduct));
  if (!items.length && products.size) catalog.append(el('p', 'Keine Artikel in dieser Kategorie.'));
}

function updateEditorFields() {
  const customCategory = byId('category').value === newCategoryValue;
  byId('newCategoryField').hidden = !customCategory;
  byId('newCategory').required = customCategory;
  byId('noteLabelField').hidden = byId('noteEnabled').value !== 'yes';
}

function productImage(product) {
  if (product.uploadedImage?.startsWith('data:image/jpeg;base64,')) return product.uploadedImage;
  return product.image?.startsWith('https://') ? product.image : '';
}

function updateImagePreview() {
  const preview = byId('imagePreview');
  const source = productImage({uploadedImage, image: byId('image').value.trim()});
  preview.hidden = !source;
  if (source) preview.src = source;
  else preview.removeAttribute('src');
  byId('removeImage').hidden = !uploadedImage;
}

function imageMessage(text) {
  const message = byId('imageStatus');
  message.textContent = text;
  message.hidden = !text;
}

async function encodeProductImage(file) {
  if (!supportedImageTypes.has(file.type)) throw Error('Bitte wähle ein Bild im Format JPG, PNG oder WebP.');
  if (file.size > maxInputImageBytes) throw Error('Das Originalbild darf bis zu 20 MB groß sein.');
  const url = URL.createObjectURL(file);
  const image = new Image();
  try {
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context || !image.naturalWidth || !image.naturalHeight) throw Error('Das Bild konnte nicht gelesen werden.');
    for (const [edge, quality] of [[900, .82], [720, .74], [560, .7], [400, .64], [300, .58]]) {
      const factor = Math.min(1, edge / Math.max(image.naturalWidth, image.naturalHeight));
      canvas.width = Math.max(1, Math.round(image.naturalWidth * factor));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * factor));
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const encoded = canvas.toDataURL('image/jpeg', quality);
      if (encoded.startsWith('data:image/jpeg;base64,') && encoded.length <= maxImageLength) return encoded;
    }
    throw Error('Das Bild konnte nicht ausreichend verkleinert werden.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function selectImage(event) {
  const file = event.target.files[0];
  if (!file || saving) return;
  const version = ++imageVersion;
  imageProcessing = true;
  byId('saveProduct').disabled = true;
  imageMessage('Bild wird vorbereitet …');
  try {
    const encoded = await encodeProductImage(file);
    if (version !== imageVersion) return;
    uploadedImage = encoded;
    updateImagePreview();
    imageMessage('Bild ist bereit. Mit „Speichern“ wird es zum Artikel hinzugefügt.');
  } catch (error) {
    if (version === imageVersion) imageMessage(error.message || 'Das Bild konnte nicht gelesen werden.');
  } finally {
    if (version === imageVersion) {
      imageProcessing = false;
      byId('saveProduct').disabled = false;
      event.target.value = '';
    }
  }
}

function closeEditor() {
  editor.hidden = true;
  editing = null;
  ++imageVersion;
  imageProcessing = false;
  uploadedImage = '';
  byId('saveProduct').disabled = false;
  editor.reset();
  imageMessage('');
  updateImagePreview();
  variants.replaceChildren();
  byId('editorStatus').textContent = '';
}

function openEditor(product = null) {
  if (saving || !mayManage()) return;
  closeEditor();
  editing = product;
  const category = byId('category');
  setCategoryOptions(category, 'Kategorie hinzufügen …', newCategoryValue);
  category.value = product ? productCategory(product.data) : 'Bekleidung';
  byId('editorTitle').textContent = product ? 'Artikel bearbeiten' : 'Artikel anlegen';
  if (product) {
    const data = product.data;
    byId('name').value = data.name;
    byId('description').value = data.description;
    byId('image').value = data.image || '';
    uploadedImage = data.uploadedImage || '';
    byId('price').value = (data.priceCents / 100).toFixed(2);
    byId('active').value = data.active ? 'yes' : 'no';
    byId('noteEnabled').value = data.noteLabel ? 'yes' : 'no';
    byId('noteLabel').value = data.noteLabel || '';
    data.variants.forEach(addVariant);
  } else addVariant();
  updateEditorFields();
  updateImagePreview();
  editor.hidden = false;
  byId('name').focus();
}

function readProduct() {
  const name = byId('name').value.trim();
  const image = byId('image').value.trim();
  if (!name) throw Error('Bitte gib einen Artikelnamen ein.');
  if (image && !image.startsWith('https://')) throw Error('Die Bild-URL muss mit https:// beginnen.');
  const selectedCategory = byId('category').value;
  const customCategory = byId('newCategory').value.trim();
  if (selectedCategory === newCategoryValue && (!customCategory || customCategory === newCategoryValue)) {
    throw Error('Bitte gib einen gültigen Kategorienamen ein.');
  }
  const category = selectedCategory === newCategoryValue
    ? categories().find(item => item.toLowerCase() === customCategory.toLowerCase()) || customCategory
    : selectedCategory;
  const noteLabel = byId('noteEnabled').value === 'yes'
    ? byId('noteLabel').value.trim() || 'Hinweis zur Bestellung' : '';
  const sizes = new Set();
  const sizesWithStock = [...variants.children].map(row => {
    const size = row.querySelector('.size').value.trim();
    const delivery = row.querySelector('.lead').value.trim();
    if (!size || !delivery) throw Error('Gib für jede Größe eine Bezeichnung und Lieferzeit ein.');
    if (sizes.has(size.toLowerCase())) throw Error('Jede Größe darf nur einmal vorkommen.');
    sizes.add(size.toLowerCase());
    const orderOnly = row.querySelector('.stock-mode').value === 'order';
    return {size, stock: orderOnly ? 0 : row.querySelector('.stock').valueAsNumber, delivery, orderOnly};
  });
  return {name, image, uploadedImage, category, noteLabel, description: byId('description').value.trim(),
    priceCents: Math.round(byId('price').valueAsNumber * 100), active: byId('active').value === 'yes',
    variants: sizesWithStock, updatedAt: firebase.firestore.FieldValue.serverTimestamp()};
}

editor.onsubmit = async event => {
  event.preventDefault();
  if (saving || imageProcessing || !mayManage()) return;
  const version = viewVersion;
  const product = editing;
  const message = byId('editorStatus');
  const controls = [...editor.querySelectorAll('input, textarea, select, button')].filter(node => !node.disabled);
  try {
    const data = readProduct();
    saving = true;
    controls.forEach(node => { node.disabled = true; });
    message.textContent = 'Artikel wird gespeichert …';
    if (!product) await collection().add(data);
    else await db.runTransaction(async transaction => {
      const latest = await transaction.get(product.ref);
      if (!latest.exists || !latest.data().updatedAt.isEqual(product.data.updatedAt)) {
        throw Error('Der Artikel wurde inzwischen geändert. Öffne den Bereich neu, bevor du den Bestand bearbeitest.');
      }
      transaction.update(product.ref, data);
    });
    if (version === viewVersion) await load();
  } catch (error) {
    if (version === viewVersion) message.textContent = error.message || 'Artikel konnte nicht gespeichert werden.';
  } finally {
    saving = false;
    controls.forEach(node => { node.disabled = false; });
  }
};

async function load() {
  const version = ++viewVersion;
  closeEditor();
  byId('shop').hidden = true;
  byId('newProduct').hidden = true;
  byId('status').textContent = 'Artikel werden geladen …';
  const admin = mayManage();
  const rememberedFilter = byId('categoryFilter').value;
  try {
    const ref = collection();
    const snapshot = await (admin ? ref : ref.where('active', '==', true)).get({source: 'server'});
    if (version !== viewVersion) return;
    const items = snapshot.docs.map(doc => ({id: doc.id, ref: doc.ref, data: doc.data()}))
      .sort((a, b) => a.data.name.localeCompare(b.data.name, 'de'));
    products = new Map(items.map(item => [item.id, item]));
    cart = readCart();
    const categoryFilter = byId('categoryFilter');
    setCategoryOptions(categoryFilter, 'Alle Kategorien', '');
    categoryFilter.value = categories().includes(rememberedFilter) ? rememberedFilter : '';
    renderCatalog();
    renderCart();
    byId('newProduct').hidden = !admin;
    byId('shop').hidden = false;
    byId('status').textContent = items.length ? '' : 'In diesem Bereich gibt es noch keine Artikel.';
  } catch (error) {
    if (version === viewVersion) byId('status').textContent = 'Der Katalog konnte nicht geladen werden.';
  }
}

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

byId('newProduct').onclick = () => openEditor();
byId('addVariant').onclick = () => addVariant();
byId('cancel').onclick = closeEditor;
byId('imageFile').onchange = selectImage;
byId('image').oninput = updateImagePreview;
byId('removeImage').onclick = () => {
  ++imageVersion;
  imageProcessing = false;
  byId('saveProduct').disabled = false;
  byId('imageFile').value = '';
  uploadedImage = '';
  updateImagePreview();
  imageMessage('Das hochgeladene Bild wird beim Speichern entfernt.');
};
byId('category').onchange = updateEditorFields;
byId('noteEnabled').onchange = updateEditorFields;
byId('categoryFilter').onchange = renderCatalog;
scopeSelect.onchange = () => {
  byId('categoryFilter').value = '';
  load();
};

auth.onAuthStateChanged(async user => {
  const version = ++authVersion;
  ++viewVersion;
  closeEditor();
  byId('toolbar').hidden = true;
  byId('shop').hidden = true;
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
    if (version === authVersion) byId('status').textContent = error.message || 'Die Organisation konnte nicht geladen werden.';
  }
});
