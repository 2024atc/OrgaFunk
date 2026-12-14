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
let responsibleUid = '';
let submittingOrder = false;
let ordersVersion = 0;
let orderData = [];
let orderDataReady = false;
const maxOrderLines = 5;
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

function scopeRef() {
  return collection().parent;
}

function orderRef() {
  return scopeRef().collection('bestellungen');
}

function responsibilityRef() {
  return scopeRef().collection('einstellungen').doc('bestellungen');
}

function mayManage() {
  return scopes?.get(scopeSelect.value)?.admin === true;
}

function price(cents) {
  return euro.format(cents / 100);
}

function delivery(variant, quantity) {
  const lead = variant.delivery?.trim();
  const estimate = lead && !/^0+(?:[.,]0+)?$/.test(lead) ? ' · voraussichtlich ' + lead : '';
  if (variant.orderOnly) return 'Nur auf Bestellung' + estimate;
  const stock = variant.stock + ' auf Lager';
  if (!quantity) return stock;
  const remaining = Math.max(0, variant.stock - quantity);
  const toOrder = Math.max(0, quantity - variant.stock);
  const shortfall = toOrder
    ? ' · ' + toOrder + (toOrder === 1 ? ' muss' : ' müssen') + ' bestellt werden' + estimate
    : '';
  return stock + ' · Rest nach Auswahl ' + remaining + shortfall;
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
      if (submittingOrder || !amount.checkValidity() || !amount.value) {
        amount.value = String(line.quantity);
        return;
      }
      line.quantity = amount.valueAsNumber;
      saveCart();
      renderCart();
    };
    item.append(el('strong', product.name + ' · ' + line.size));
    if (line.note) item.append(el('p', line.note));
    const totalForSize = cart.reduce((sum, item) => item.productId === line.productId && item.size === line.size
      ? sum + item.quantity : sum, 0);
    item.append(
      el('small', delivery(variant, totalForSize)),
      el('p', line.quantity + ' × ' + price(product.priceCents) + ' = ' + price(cents)),
      field('Menge', amount), action('Entfernen', () => {
        if (submittingOrder) return;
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
  refreshCheckout();
}

function addToCart(productId, size, quantity, note = '') {
  const cleanNote = note.trim();
  const existing = cart.find(line => line.productId === productId && line.size === size && line.note === cleanNote);
  if ((!existing && cart.length >= maxOrderLines) || (existing?.quantity || 0) + quantity > 999) return false;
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
      stock.textContent = delivery(variant, count);
    };
    size.onchange = update;
    quantity.oninput = update;
    update();
    form.onsubmit = event => {
      event.preventDefault();
      if (submittingOrder) return;
      byId('checkoutStatus').textContent = '';
      message.textContent = addToCart(id, size.value, quantity.valueAsNumber, data.noteLabel ? note.value : '')
        ? 'Zum Warenkorb hinzugefügt.'
        : 'Der Warenkorb fasst fünf Positionen mit jeweils bis zu 999 Stück.';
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

const orderStatuses = {new: 'Eingegangen', ordered: 'Beim Lieferanten bestellt', issued: 'Ausgegeben'};

function mayHandleOrders() {
  return mayManage() || responsibleUid === userId;
}

function refreshCheckout() {
  byId('placeOrder').disabled = submittingOrder || !cart.length || !responsibleUid;
  if (!responsibleUid) byId('checkoutStatus').textContent = 'Für diesen Bereich muss zuerst eine zuständige Person eingetragen werden.';
}

async function changeResponsibility(event) {
  event.preventDefault();
  const version = viewVersion;
  const uid = byId('responsibleUid').value.trim();
  const status = byId('responsibilityStatus');
  if (!uid || uid.includes('/')) {
    status.textContent = 'Bitte gib eine gültige OrgaFunk-Nutzer-ID ein.';
    return;
  }
  const button = byId('responsibility').querySelector('[type=submit]');
  button.disabled = true;
  try {
    await responsibilityRef().set({uid});
    if (version !== viewVersion) return;
    responsibleUid = uid;
    byId('checkoutStatus').textContent = '';
    status.textContent = 'Zuständigkeit gespeichert.';
    refreshCheckout();
    await loadOrders();
  } catch (error) {
    if (version === viewVersion) status.textContent = 'Zuständigkeit konnte nicht gespeichert werden. Prüfe, ob das Mitglied zu diesem Bereich gehört.';
  } finally {
    button.disabled = false;
  }
}

function buildOrderLines() {
  return cart.map(line => {
    const data = products.get(line.productId)?.data;
    const variantIndex = data?.variants.findIndex(variant => variant.size === line.size) ?? -1;
    if (!data?.active || variantIndex < 0) throw Error('Ein Artikel ist nicht mehr verfügbar. Bitte lade den Shop neu.');
    return {productId: line.productId, variantIndex, size: line.size, name: data.name,
      quantity: line.quantity, priceCents: data.priceCents, note: data.noteLabel ? line.note : ''};
  });
}

function reserveProduct(data, lines) {
  if (!data?.active) throw Error('Ein Artikel ist nicht mehr verfügbar. Bitte lade den Shop neu.');
  const quantities = new Map();
  for (const line of lines) {
    const variant = data.variants[line.variantIndex];
    if (!variant || variant.size !== line.size || data.name !== line.name
      || data.priceCents !== line.priceCents || (line.note && !data.noteLabel)) {
      throw Error('Ein Artikel wurde geändert. Bitte lade den Shop neu und prüfe deinen Warenkorb.');
    }
    quantities.set(line.variantIndex, (quantities.get(line.variantIndex) || 0) + line.quantity);
  }
  return data.variants.map((variant, index) => {
    const quantity = quantities.get(index);
    return quantity && !variant.orderOnly
      ? {...variant, stock: Math.max(0, variant.stock - quantity)}
      : variant;
  });
}

function allocateOrderLines(data, lines) {
  const remaining = data.variants.map(variant => variant.orderOnly ? 0 : variant.stock);
  return lines.map(line => {
    const reservedQuantity = Math.min(remaining[line.variantIndex], line.quantity);
    remaining[line.variantIndex] -= reservedQuantity;
    return {...line, reservedQuantity};
  });
}

async function commitOrder(order, buyerUid, buyerName, lines) {
  const scope = order.parent.parent;
  const productsToReserve = new Map();
  for (const [index, line] of lines.entries()) {
    if (!productsToReserve.has(line.productId)) productsToReserve.set(line.productId, []);
    productsToReserve.get(line.productId).push({index, line});
  }
  await db.runTransaction(async transaction => {
    const enrichedLines = [...lines];
    const products = await Promise.all([...productsToReserve].map(async ([id, entries]) => {
      const ref = scope.collection('artikel').doc(id);
      const snapshot = await transaction.get(ref);
      const data = snapshot.data();
      const productLines = entries.map(entry => entry.line);
      const variants = reserveProduct(data, productLines);
      const allocated = allocateOrderLines(data, productLines);
      entries.forEach((entry, index) => { enrichedLines[entry.index] = allocated[index]; });
      return {ref, variants};
    }));
    const timestamp = firebase.firestore.FieldValue.serverTimestamp();
    for (const product of products) {
      transaction.update(product.ref, {variants: product.variants, updatedAt: timestamp, reservationOrder: order.id});
    }
    transaction.set(order, {buyerUid, buyerName, lines: enrichedLines, status: 'new', createdAt: timestamp});
  });
}

async function placeOrder() {
  if (submittingOrder || !responsibleUid || !cart.length) return;
  const version = viewVersion;
  const uid = userId;
  const message = byId('checkoutStatus');
  const currentCartKey = cartKey();
  const storedCart = sessionStorage.getItem(currentCartKey);
  const payload = JSON.stringify(cart);
  const retryKey = currentCartKey + ':bestellung';
  const ref = orderRef();
  submittingOrder = true;
  refreshCheckout();
  try {
    const lines = buildOrderLines();
    const seen = JSON.parse(sessionStorage.getItem(retryKey) || 'null');
    const order = seen?.payload === payload ? ref.doc(seen.id) : ref.doc();
    sessionStorage.setItem(retryKey, JSON.stringify({payload, id: order.id}));
    message.textContent = 'Bestellung wird übermittelt …';
    const profile = await db.collection('rollen').doc(uid).get({source: 'server'});
    const name = profile.data()?.anzeigename;
    const buyerName = typeof name === 'string' && name.length > 0 && name.length <= 80 ? name : 'Mitglied';
    if (version !== viewVersion || uid !== auth.currentUser?.uid) return;
    try {
      await commitOrder(order, uid, buyerName, lines);
    } catch (error) {
      const existing = await order.get({source: 'server'}).catch(() => null);
      if (!existing?.exists || existing.data().buyerUid !== uid) throw error;
    }
    sessionStorage.removeItem(retryKey);
    if (sessionStorage.getItem(currentCartKey) === storedCart) sessionStorage.removeItem(currentCartKey);
    if (version === viewVersion) {
      await load();
      if (userId === uid && cartKey() === currentCartKey) {
        message.textContent = 'Bestellung abgeschickt. Du findest sie unten in der Bestellübersicht.';
      }
    }
  } catch (error) {
    console.error('Vereinsshop: Bestellung fehlgeschlagen', error);
    if (version === viewVersion) {
      const code = String(error?.code || '').replace(/^firestore\//, '');
      if (code === 'permission-denied') {
        message.textContent = 'Bestellung von Firestore abgelehnt (permission-denied). Prüfe die veröffentlichten Shop-Regeln und die Mitgliedsberechtigung.';
      } else if (code === 'unavailable' || code === 'deadline-exceeded') {
        message.textContent = 'Keine stabile Verbindung zu Firestore (' + code + '). Der Warenkorb bleibt erhalten.';
      } else if (code) {
        message.textContent = 'Bestellung konnte nicht gespeichert werden (' + code + ').';
      } else {
        message.textContent = error?.message || 'Bestellung konnte nicht bestätigt werden.';
      }
    }
  } finally {
    submittingOrder = false;
    refreshCheckout();
  }
}

function orderTotal(order) {
  return order.lines.reduce((total, line) => total + line.quantity * line.priceCents, 0);
}

function orderDate(timestamp) {
  return timestamp?.toDate()?.toLocaleString('de-DE') || '–';
}

function orderUpdate(order, status, recipient, paid, timestamp) {
  const data = {issuedTo: recipient.trim(), paid};
  if (paid !== (order.paid === true)) data.paidAt = paid ? timestamp : null;
  if (status !== order.status) {
    data.status = status;
    data.handledAt = timestamp;
    if (status === 'issued') data.issuedAt = timestamp;
  }
  return data;
}

function reservedForLine(order, index) {
  const line = order.lines[index];
  const reserved = line.reservedQuantity ?? order.legacyReserved?.[index];
  return Number.isInteger(reserved) && reserved >= 0 && reserved <= line.quantity ? reserved : null;
}

function stockVariant(line, stockProducts) {
  return stockProducts.get(line.productId)?.variants?.find(item => item.size === line.size);
}

function stockKey(line) {
  return JSON.stringify([line.productId, line.size]);
}

function calculateReorderNeeds(docs, stockProducts) {
  const available = new Map();
  const uncertain = new Set();
  const result = new Map();
  const pending = docs.filter(doc => doc.data().status === 'new').slice().reverse();
  for (const doc of pending) {
    const order = doc.data();
    order.lines.forEach((line, index) => {
      if (reservedForLine(order, index) === null) uncertain.add(stockKey(line));
    });
  }
  for (const doc of pending) {
    const order = doc.data();
    result.set(doc.id, order.lines.map((line, index) => {
      const reserved = reservedForLine(order, index);
      if (reserved === null) return null;
      const missing = line.quantity - reserved;
      if (!missing) return 0;
      const variant = stockVariant(line, stockProducts);
      const key = stockKey(line);
      if (!variant || uncertain.has(key)) return null;
      if (!available.has(key)) available.set(key, variant.orderOnly ? 0 : variant.stock);
      const covered = Math.min(missing, available.get(key));
      available.set(key, available.get(key) - covered);
      return missing - covered;
    }));
  }
  return result;
}

function summarizeDemand(docs, stockProducts, reorderNeeds) {
  const rows = new Map();
  function getRow(line, name, free) {
    const key = stockKey(line);
    if (!rows.has(key)) rows.set(key, {
      name, size: line.size, free, open: 0, reserved: 0, unknownReserved: 0,
      supplier: 0, unknownSupplier: false, toOrder: 0, unknownNeed: false
    });
    return rows.get(key);
  }
  for (const [productId, product] of stockProducts) {
    for (const variant of product.variants) {
      getRow({productId, size: variant.size}, product.name, variant.orderOnly ? 0 : variant.stock);
    }
  }
  for (const doc of docs) {
    const order = doc.data();
    if (order.status === 'issued') continue;
    order.lines.forEach((line, index) => {
      const row = getRow(line, line.name, null);
      row.open += line.quantity;
      const reserved = reservedForLine(order, index);
      if (reserved === null) row.unknownReserved += line.quantity;
      else row.reserved += reserved;
      if (order.status === 'ordered') {
        if (reserved === null) row.unknownSupplier = true;
        else row.supplier += line.quantity - reserved;
      } else {
        const need = reorderNeeds.get(doc.id)?.[index];
        if (need === null || need === undefined) row.unknownNeed = true;
        else row.toOrder += need;
      }
    });
  }
  return [...rows.values()].sort((a, b) =>
    a.name.localeCompare(b.name, 'de') || a.size.localeCompare(b.size, 'de', {numeric: true}));
}

function renderTotalDemand(docs, stockProducts, reorderNeeds, stockLoaded) {
  const rows = summarizeDemand(docs, stockProducts, reorderNeeds);
  const format = (known, unknown) => unknown ? (known ? known + ' + ?' : '?') : known;
  byId('totalDemandStatus').textContent = (stockLoaded
    ? 'Stand: ' + new Date().toLocaleString('de-DE') + '. '
    : 'Aktueller Lagerbestand konnte nicht geladen werden. ') +
    'Offene Bestellmengen enthalten alle noch nicht ausgegebenen Positionen. Der freie Bestand ist bereits um Reservierungen vermindert. ' +
    'Die Fehlmenge berücksichtigt Reservierungen, markierte Lieferantenbestellungen und aktuell freien Bestand. ? steht für fehlende Angaben bei Altbestellungen oder fehlenden Lagerdaten.';
  const table = reportTable(
    ['Artikel', 'Größe', 'Offene Bestellmenge', 'Bereits reserviert', 'Aktuell frei auf Lager', 'Beim Lieferanten bestellt', 'Fehlmenge / noch bestellen'],
    rows.map(row => [
      row.name, row.size, row.open, format(row.reserved, row.unknownReserved > 0),
      row.free ?? '–', format(row.supplier, row.unknownSupplier),
      format(row.toOrder, row.unknownNeed)
    ]), 'Keine Artikel oder offenen Bestellungen vorhanden.'
  );
  byId('totalDemandTable').replaceChildren(table);
  byId('totalDemand').hidden = false;
}

function stockInformation(line, order, index, stockProducts, reorderNeeds) {
  const variant = stockVariant(line, stockProducts);
  const available = variant ? 'Aktuell frei verfügbar: ' + (variant.orderOnly ? 0 : variant.stock) + ' Stück' : 'Aktueller Bestand nicht verfügbar';
  const reserved = reservedForLine(order, index);
  if (reserved === null) return available + ' · Lagerzuteilung bei dieser älteren Bestellung nicht erfasst';
  const shortage = line.quantity - reserved;
  const base = available + ' · Bei Bestellung reserviert: ' + reserved + ' Stück · Ursprünglicher Nachbestellbedarf: ' + shortage + ' Stück';
  if (order.status === 'ordered') return base + ' · Lieferantenbestellung markiert';
  const needed = reorderNeeds[index];
  return base + (needed === null || needed === undefined
    ? ' · Aktueller Nachbestellbedarf nicht sicher bestimmbar'
    : ' · Noch nachzubestellen: ' + needed + ' Stück');
}

function renderOrder(doc, manage, stockProducts = new Map(), reorderNeeds = []) {
  const order = doc.data();
  const version = viewVersion;
  const card = el('article', undefined, {className: 'card stack'});
  const date = orderDate(order.createdAt);
  card.append(el('h3', orderStatuses[order.status]), el('p', [manage ? order.buyerName : '', date].filter(Boolean).join(' · ')));
  const list = el('ul');
  const legacyInputs = new Map();
  for (const [index, line] of order.lines.entries()) {
    const detail = line.quantity + ' × ' + line.name + ' · ' + line.size + ' · ' + price(line.priceCents) + ' je Stück';
    const item = el('li', line.note ? detail + ' · Hinweis: ' + line.note : detail);
    if (manage && order.status !== 'issued') {
      item.append(el('p', stockInformation(line, order, index, stockProducts, reorderNeeds), {className: 'hint'}));
      if (!Number.isInteger(line.reservedQuantity)) {
        const existing = reservedForLine(order, index);
        const input = el('input', undefined, {type: 'number', min: '0', max: String(line.quantity),
          step: '1', value: existing === null ? '' : String(existing), className: 'quantity'});
        legacyInputs.set(index, input);
        item.append(field('Bei dieser Altbestellung bereits reservierte Stückzahl nachtragen', input),
          el('p', 'Nur zur Bedarfsermittlung. Der aktuelle Lagerbestand wird dadurch nicht geändert.', {className: 'hint'}));
      }
    }
    list.append(item);
  }
  card.append(list, el('strong', 'Gesamt ' + price(orderTotal(order))),
    el('p', order.paid === true ? 'Bezahlt' : 'Zahlung offen'));
  if (order.status === 'issued') {
    card.append(el('p', 'Ausgegeben am ' + orderDate(order.issuedAt || order.handledAt)
      + (order.issuedTo ? ' · an ' + order.issuedTo : ' · Empfänger nicht erfasst')));
  }
  if (!manage) return card;

  const recipient = el('input', undefined, {type: 'text', maxLength: 120,
    value: order.issuedTo || (order.status === 'issued' ? '' : order.buyerName || ''), placeholder: 'Name'});
  const paid = el('input', undefined, {type: 'checkbox', checked: order.paid === true});
  const paymentLabel = el('label', undefined, {className: 'payment-field'});
  paymentLabel.append(paid, el('span', 'Betrag erhalten'));
  const fields = el('div', undefined, {className: 'order-fields'});
  fields.append(field('Ausgegeben an', recipient), paymentLabel);
  const message = el('p', '', {className: 'hint'});
  message.setAttribute('role', 'status');
  const buttons = el('div', undefined, {className: 'row'});
  async function save(state) {
    if (version !== viewVersion) return;
    if (state === 'issued' && order.status !== 'issued' && !recipient.value.trim()) {
      message.textContent = 'Bitte gib an, an wen die Bestellung ausgegeben wurde.';
      recipient.focus();
      return;
    }
    if (state === 'issued' && order.status !== 'issued' && !confirm('Die Ausgabe aller Positionen bestätigen?')) return;
    const legacyReserved = order.lines.map((line, index) => {
      const input = legacyInputs.get(index);
      return input ? (input.value === '' ? null : input.valueAsNumber) : order.legacyReserved?.[index] ?? null;
    });
    if (legacyReserved.some((value, index) => value !== null && (!Number.isInteger(value) || value < 0 || value > order.lines[index].quantity))) {
      message.textContent = 'Bitte gib eine gültige bereits reservierte Stückzahl ein.';
      return;
    }
    const controls = [recipient, paid, ...legacyInputs.values(), ...buttons.children];
    controls.forEach(control => { control.disabled = true; });
    try {
      await db.runTransaction(async transaction => {
        const latest = await transaction.get(doc.ref);
        const data = latest.data();
        if (!latest.exists || data.status !== order.status || data.issuedTo !== order.issuedTo
          || data.paid !== order.paid || JSON.stringify(data.legacyReserved) !== JSON.stringify(order.legacyReserved))
          throw Error('Bestellung wurde zwischenzeitlich geändert.');
        const update = orderUpdate(data, state, recipient.value, paid.checked, firebase.firestore.FieldValue.serverTimestamp());
        if (legacyInputs.size) update.legacyReserved = legacyReserved;
        transaction.update(doc.ref, update);
      });
      if (version === viewVersion) await loadOrders();
    } catch (error) {
      message.textContent = 'Änderung konnte nicht gespeichert werden. Aktualisiere die Bestellübersicht.';
      controls.forEach(control => { control.disabled = false; });
    }
  }
  buttons.append(action('Angaben speichern', () => save(order.status), true));
  if (order.status === 'new') {
    buttons.append(action('Als beim Lieferanten bestellt markieren', () => save('ordered'), true));
  }
  if (order.status !== 'issued') {
    buttons.append(action('Ausgabe bestätigen', () => save('issued')));
  }
  card.append(fields, buttons, message);
  return card;
}

function dateKey(timestamp) {
  if (!timestamp) return '';
  const date = timestamp instanceof Date ? timestamp : timestamp.toDate();
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0')
    + '-' + String(date.getDate()).padStart(2, '0');
}

function splitOrders(orders) {
  return {
    open: orders.filter(order => order.status !== 'issued'),
    issued: orders.filter(order => order.status === 'issued')
  };
}

function makeReport(orders, from, to) {
  const inPeriod = timestamp => {
    const date = dateKey(timestamp);
    return date && date >= from && date <= to;
  };
  const placed = orders.filter(order => inPeriod(order.createdAt));
  const issued = orders.filter(order => order.status === 'issued' && inPeriod(order.issuedAt || order.handledAt));
  const unpaid = placed.filter(order => order.paid !== true);
  const articles = new Map();
  for (const order of placed) {
    for (const line of order.lines) {
      let article = articles.get(line.productId);
      if (!article) {
        article = {name: line.name, quantity: 0, cents: 0, sizes: new Map()};
        articles.set(line.productId, article);
      }
      article.quantity += line.quantity;
      article.cents += line.quantity * line.priceCents;
      article.sizes.set(line.size, (article.sizes.get(line.size) || 0) + line.quantity);
    }
  }
  return {
    placed: placed.length,
    issued: issued.length,
    placedIssued: placed.filter(order => order.status === 'issued').length,
    total: placed.reduce((sum, order) => sum + orderTotal(order), 0),
    openPayments: unpaid.reduce((sum, order) => sum + orderTotal(order), 0),
    unpaid,
    articles: [...articles.values()].sort((a, b) => a.name.localeCompare(b.name, 'de'))
  };
}

function reportTable(headers, rows, emptyText = 'Keine Einträge im gewählten Zeitraum.') {
  const wrapper = el('div', undefined, {className: 'report-table'});
  if (!rows.length) {
    wrapper.append(el('p', emptyText));
    return wrapper;
  }
  const table = el('table');
  const head = el('thead');
  const header = el('tr');
  header.append(...headers.map(text => el('th', text, {scope: 'col'})));
  head.append(header);
  const body = el('tbody');
  for (const row of rows) {
    const tr = el('tr');
    tr.append(...row.map(cell => el('td', String(cell))));
    body.append(tr);
  }
  table.append(head, body);
  wrapper.append(table);
  return wrapper;
}

function reportDateLabel(date) {
  return date.split('-').reverse().join('.');
}

function renderReport() {
  const output = byId('reportOutput');
  const button = byId('printReport');
  const status = byId('reportStatus');
  const from = byId('reportFrom').value;
  const to = byId('reportTo').value;
  if (!mayHandleOrders() || !orderDataReady || !from || !to || from > to) {
    output.hidden = true;
    button.disabled = true;
    status.textContent = 'Bitte wähle einen gültigen Zeitraum und lade die Bestellungen.';
    return false;
  }
  const report = makeReport(orderData, from, to);
  output.replaceChildren(
    el('h2', 'OrgaFunk – Bestellbericht'),
    el('p', group + ' · ' + (scopes.get(scopeSelect.value)?.label || scopeSelect.value)),
    el('p', reportDateLabel(from) + ' bis ' + reportDateLabel(to) + ' (einschließlich)'),
    el('p', 'Stand: ' + new Date().toLocaleString('de-DE')),
    reportTable(['Kennzahl', 'Wert'], [
      ['Aufgegebene Bestellungen im Zeitraum', report.placed],
      ['Ausgaben im Zeitraum (auch ältere Bestellungen)', report.issued],
      ['Bestellungen aus dem Zeitraum, inzwischen ausgegeben', report.placedIssued],
      ['Bestellwert im Zeitraum', price(report.total)],
      ['Noch offen – Bestellungen aus dem Zeitraum', report.placed - report.placedIssued],
      ['Erhaltene Zahlungen (Bestellungen aus dem Zeitraum)', price(report.total - report.openPayments)],
      ['Offene Zahlungen (' + report.unpaid.length + ' Bestellungen)', price(report.openPayments)]
    ]),
    el('h3', 'Bestellte Artikel'),
    reportTable(['Artikel', 'Größen / Menge', 'Gesamtmenge', 'Bestellwert'], report.articles.map(article => [
      article.name, [...article.sizes].map(([size, quantity]) => size + ': ' + quantity).join(' · '),
      article.quantity, price(article.cents)
    ])),
    el('h3', 'Noch nicht als bezahlt markiert'),
    reportTable(['Bestelldatum', 'Besteller / Empfänger', 'Artikel', 'Status', 'Offener Betrag'], report.unpaid.map(order => [
      orderDate(order.createdAt), [order.buyerName, order.issuedTo ? 'Ausgegeben an: ' + order.issuedTo : ''].filter(Boolean).join(' · '),
      order.lines.map(line => line.quantity + ' × ' + line.name + ' (' + line.size + ')').join(' · '),
      orderStatuses[order.status], price(orderTotal(order))
    ])),
    el('p', 'Offene Zahlungen und Bearbeitungsstatus entsprechen dem aktuellen Stand der im Zeitraum aufgegebenen Bestellungen. Ältere Bestellungen ohne Zahlungskennzeichen gelten als offen.')
  );
  status.textContent = '';
  output.hidden = false;
  button.disabled = false;
  return true;
}

async function loadOrders() {
  const view = viewVersion;
  const request = ++ordersVersion;
  const uid = userId;
  const manage = mayHandleOrders();
  const current = () => view === viewVersion && request === ordersVersion;
  const status = byId('ordersStatus');
  status.textContent = 'Bestellungen werden geladen …';
  const list = byId('orderList');
  const issuedList = byId('issuedList');
  const archive = byId('issuedArchive');
  const report = byId('orderReport');
  const refreshReport = !byId('reportOutput').hidden;
  orderDataReady = false;
  orderData = [];
  byId('printReport').disabled = true;
  byId('reportOutput').hidden = true;
  archive.hidden = true;
  report.hidden = true;
  byId('totalDemand').hidden = true;
  byId('totalDemandTable').replaceChildren();
  list.replaceChildren();
  issuedList.replaceChildren();
  byId('ordersTitle').textContent = manage ? 'Bestellungen verwalten' : 'Meine Bestellungen';
  try {
    const ref = orderRef();
    const snapshot = await (manage ? ref : ref.where('buyerUid', '==', uid)).get({source: 'server'});
    if (!current()) return;
    const docs = snapshot.docs.sort((a, b) => b.data().createdAt.toMillis() - a.data().createdAt.toMillis());
    const pending = docs.filter(doc => doc.data().status === 'new').length;
    status.textContent = !docs.length ? 'Es gibt noch keine Bestellungen.'
      : manage && pending ? pending + ' neue Bestellung(en)' : '';
    let stockProducts = new Map();
    let stockLoaded = false;
    if (manage) {
      try {
        const catalog = await collection().get({source: 'server'});
        stockProducts = new Map(catalog.docs.map(doc => [doc.id, doc.data()]));
        stockLoaded = true;
      } catch (error) {
        console.error('Vereinsshop: Lagerbestand konnte nicht aktualisiert werden', error);
        status.textContent += (status.textContent ? ' · ' : '') + 'Aktuelle Lagerbestände konnten nicht geladen werden.';
      }
      if (!current()) return;
    }
    const split = splitOrders(docs.map(doc => ({status: doc.data().status, doc})));
    const reorderNeeds = manage ? calculateReorderNeeds(docs, stockProducts) : new Map();
    list.replaceChildren(...split.open.map(item => renderOrder(item.doc, manage, stockProducts, reorderNeeds.get(item.doc.id))));
    if (!split.open.length) list.append(el('p', 'Keine offenen Bestellungen.'));
    issuedList.replaceChildren(...split.issued.map(item => renderOrder(item.doc, manage)));
    if (!split.issued.length) issuedList.append(el('p', 'Keine erledigten Bestellungen.'));
    byId('issuedSummary').textContent = (manage ? 'Ausgegebene Bestellungen' : 'Erledigte Bestellungen') + ' (' + split.issued.length + ')';
    archive.hidden = false;
    if (manage) {
      renderTotalDemand(docs, stockProducts, reorderNeeds, stockLoaded);
      if (split.open.length) {
        list.prepend(el('p', 'Der freie Bestand wird für die Bedarfsvorschau auf offene, noch nicht beim Lieferanten bestellte Positionen in Bestellreihenfolge verteilt. Die Vorschau ändert den Lagerbestand nicht.', {className: 'hint'}));
      }
      orderData = docs.map(doc => doc.data());
      orderDataReady = true;
      report.hidden = false;
      const today = dateKey(new Date());
      if (!byId('reportFrom').value) byId('reportFrom').value = today.slice(0, 8) + '01';
      if (!byId('reportTo').value) byId('reportTo').value = today;
      if (refreshReport) renderReport();
    }

  } catch (error) {
    if (current()) showLoadError(status, 'Bestellungen konnten nicht geladen werden', error);
  }
}

async function load() {
  const version = ++viewVersion;
  closeEditor();
  responsibleUid = '';
  byId('checkoutStatus').textContent = '';
  byId('responsibilityStatus').textContent = '';
  byId('responsibility').hidden = true;
  byId('orders').hidden = true;
  byId('totalDemand').hidden = true;
  byId('totalDemandTable').replaceChildren();
  byId('issuedArchive').open = false;
  byId('reportOutput').hidden = true;
  orderDataReady = false;
  orderData = [];
  byId('orderShortcut').hidden = true;
  byId('shop').hidden = true;
  byId('newProduct').hidden = true;
  byId('status').textContent = 'Artikel werden geladen …';
  const admin = mayManage();
  const rememberedFilter = byId('categoryFilter').value;
  try {
    const ref = collection();
    const [snapshot, responsibility] = await Promise.all([
      (admin ? ref : ref.where('active', '==', true)).get({source: 'server'}),
      responsibilityRef().get({source: 'server'})
    ]);
    if (version !== viewVersion) return;
    responsibleUid = responsibility.data()?.uid || '';
    byId('responsibleUid').value = responsibleUid;
    byId('responsibility').hidden = !admin;
    byId('orders').hidden = false;
    byId('orderShortcut').hidden = false;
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
    await loadOrders();
  } catch (error) {
    if (version === viewVersion) showLoadError(byId('status'), 'Der Katalog konnte nicht geladen werden', error);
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

function ensureOrderSections() {
  if (!byId('totalDemand')) {
    byId('orderList').insertAdjacentHTML('beforebegin', `<section id="totalDemand" class="card stack" hidden aria-labelledby="totalDemandTitle">
      <h2 id="totalDemandTitle">Gesamtbedarf und Lagerbestand</h2>
      <p id="totalDemandStatus" class="hint"></p>
      <div id="totalDemandTable"></div>
    </section>`);
  }
  if (byId('issuedArchive') && byId('orderReport')) return;
  const orders = byId('orders');
  if (!orders) throw Error('Das Bestellmodul fehlt in der geladenen Shopseite.');
  byId('issuedArchive')?.remove();
  byId('orderReport')?.remove();
  orders.insertAdjacentHTML('beforeend', `<details id="issuedArchive" class="card archive" hidden>
        <summary id="issuedSummary">Ausgegebene Bestellungen</summary>
        <div id="issuedList" class="stack"></div>
      </details>
      <section id="orderReport" class="card stack" hidden>
        <h2>Bestellbericht</h2>
        <form id="reportForm" class="row">
          <label>Von <input id="reportFrom" type="date" required></label>
          <label>Bis <input id="reportTo" type="date" required></label>
          <button type="submit">Bericht anzeigen</button>
          <button id="printReport" type="button" class="ghost" disabled>Bericht drucken</button>
        </form>
        <p id="reportStatus" role="status"></p>
        <div id="reportOutput" class="stack" hidden></div>
      </section>`);
  const style = document.createElement('style');
  style.textContent = `.archive > summary { cursor: pointer; font-weight: 700; font-size: 1.1rem; padding: .2rem 0; }
    .archive[open] > summary { margin-bottom: .85rem; }
    .order-fields { display: flex; flex-wrap: wrap; align-items: end; gap: .75rem; }
    .order-fields > label:first-child { flex: 1 1 16rem; }
    .payment-field { display: flex; align-items: center; gap: .5rem; }
    .report-table { overflow-x: auto; }
    .report-table table { width: 100%; border-collapse: collapse; }
    .report-table th, .report-table td { padding: .45rem .55rem; border: 1px solid #c9d4df; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
    .report-table th { background: #e7edf2; }
    #reportOutput h3 { margin-top: .7rem; }
    @media print {
      @page { size: A4 portrait; margin: 15mm; }
      body.print-order-report { background: white !important; color: black !important; padding: 0 !important; margin: 0 !important; font-size: 10pt; }
      body.print-order-report > :not(main), .print-order-report main > :not(#orders), .print-order-report #orders > :not(#orderReport), .print-order-report #orderReport > :not(#reportOutput) { display: none !important; }
      .print-order-report main, .print-order-report #orders, .print-order-report #orderReport, .print-order-report #reportOutput { display: block !important; padding: 0 !important; margin: 0 !important; max-width: none !important; border: 0 !important; box-shadow: none !important; background: white !important; }
      #reportOutput { color: black !important; }
      #reportOutput > * { margin-bottom: .5rem; }
      .report-table { overflow: visible; }
      .report-table th, .report-table td { border-color: #777; color: black !important; }
      .report-table thead { display: table-header-group; }
      .report-table tr { break-inside: avoid; }
      #reportOutput h2, #reportOutput h3 { break-after: avoid; }
    }`;
  document.head.append(style);
}

function showLoadError(target, prefix, error) {
  console.error('Vereinsshop:', prefix, error);
  const detail = error?.code || error?.message;
  target.textContent = prefix + (detail ? ' (' + detail + ')' : '');
}

ensureOrderSections();

byId('assignSelf').onclick = () => { byId('responsibleUid').value = userId; };
byId('responsibility').onsubmit = changeResponsibility;
byId('placeOrder').onclick = placeOrder;
byId('refreshOrders').onclick = loadOrders;
byId('reportForm').onsubmit = event => {
  event.preventDefault();
  renderReport();
};
byId('printReport').onclick = async () => {
  const version = viewVersion;
  await loadOrders();
  if (version === viewVersion && renderReport()) {
    document.body.classList.add('print-order-report');
    try {
      window.print();
    } finally {
      document.body.classList.remove('print-order-report');
    }
  }
};
for (const id of ['reportFrom', 'reportTo']) {
  byId(id).onchange = () => {
    byId('reportOutput').hidden = true;
    byId('printReport').disabled = true;
    byId('reportStatus').textContent = '';
  };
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
  try {
    closeEditor();
    byId('toolbar').hidden = true;
    byId('shop').hidden = true;
    if (!user) {
      location.replace('index.html');
      return;
    }
    const organisation = sessionStorage.getItem('activeOrganisation');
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
    const requestedScope = new URLSearchParams(location.search).get('bereich');
    if (scopes.has(requestedScope)) scopeSelect.value = requestedScope;
    byId('organisation').textContent = organisation;
    byId('toolbar').hidden = false;
    await load();
  } catch (error) {
    if (version === authVersion) showLoadError(byId('status'), 'Der Vereinsshop konnte nicht gestartet werden', error);
  }
});
