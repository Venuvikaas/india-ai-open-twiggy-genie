import { setupVoice } from './voice.js';

const byId = id => document.getElementById(id);
const nodes = Object.fromEntries([
  'welcome', 'chat', 'messages', 'composer', 'message', 'send', 'cart', 'cart-panel',
  'profile-summary', 'profile-button', 'account-button', 'account-dialog', 'account-form',
  'dialog-title', 'auth-tabs', 'credentials', 'profile-fields', 'account-error',
  'account-submit', 'demo-button', 'logout-button', 'notice', 'orders-button',
  'order-panel', 'order-list', 'refresh-orders', 'new-chat', 'close-dialog',
  'orders-dialog', 'orders-history', 'orders-status', 'close-orders', 'refresh-history', 'orders-sign-in', 'reorder-last',
  'approval-banner', 'review-approval', 'approval-list', 'assistant-access', 'assistant-url',
  'create-assistant-token', 'revoke-assistant-tokens', 'assistant-credential', 'assistant-token', 'assistant-status',
  'interpreter-control', 'interpreter', 'interpreter-status', 'record-voice', 'read-replies', 'voice-status',
].map(id => [id, byId(id)]));
const defaultProfile = { city: 'Bengaluru', diet: 'veg', allergens: ['peanut'], budget: 500, address: '' };
const dietLabels = { veg: 'Vegetarian', jain: 'Jain', eggetarian: 'Eggetarian', nonveg: 'Non-vegetarian' };
const state = {
  token: sessionStorage.getItem('twiggy_session'), demo: sessionStorage.getItem('twiggy_demo') === '1',
  profile: null, cart: null, orders: new Map(), running: false, mode: 'login', evalEnabled: true,
  scope: null, approvals: [],
};
const stages = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
const statuses = { PLACED: 'Placed', ACCEPTED: 'Accepted', PREPARING: 'Preparing',
  OUT_FOR_DELIVERY: 'Out for delivery', DELIVERED: 'Delivered', CANCELLED: 'Cancelled' };
const rupees = value => '₹' + Number(value).toLocaleString('en-IN');
let activeWatch;
let noticeTimer;
let historyLoading = false;
let historyError = '';
let approvalInFlight = false;
const voice = setupVoice({ record: nodes['record-voice'], read: nodes['read-replies'],
  status: nodes['voice-status'], message: nodes.message,
  async transcribe(audio, signal) {
    if (!state.token) {
      if (!state.evalEnabled) { setDialog('login'); throw new Error('Sign in to dictate a message.'); }
      await demoSession();
    }
    const { transcript } = await json('/api/voice/transcribe', { method: 'POST', body: audio, signal });
    return transcript;
  },
});

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}
function button(label, className, action) {
  const node = element('button', className, label);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}
function showNotice(text) {
  nodes.notice.textContent = text;
  nodes.notice.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { nodes.notice.hidden = true; }, 5000);
}

async function request(path, { method = 'GET', body, signal } = {}) {
  const token = state.token;
  const audio = body instanceof Blob;
  const response = await fetch(path, {
    method,
    headers: {
      ...(body && { 'Content-Type': audio ? body.type : 'application/json' }),
      ...(token && { Authorization: 'Bearer ' + token }),
    },
    body: audio ? body : body ? JSON.stringify(body) : undefined,
    signal,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    if (response.status === 401 && token && token === state.token) setSession(null);
    throw new Error(data?.error?.message ?? 'Twiggy couldn’t complete the request.');
  }
  return response;
}
async function json(path, options) { return (await request(path, options)).json(); }

async function readEvents(response, onEvent) {
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      pending += value;
      let end;
      while ((end = pending.indexOf('\n\n')) >= 0) {
        const event = pending.slice(0, end);
        pending = pending.slice(end + 2);
        const type = event.match(/^event: (\w+)/)?.[1];
        const data = event.match(/\ndata: (.*)$/)?.[1];
        if (type && data) onEvent(type, JSON.parse(data));
      }
    }
  } finally { reader.releaseLock(); }
}

function renderProfile() {
  const profile = state.profile ?? defaultProfile;
  nodes['profile-summary'].replaceChildren();
  const rows = {
    City: profile.city, Diet: dietLabels[profile.diet],
    Allergens: profile.allergens.map(key => key === 'peanut' ? 'Peanuts' : key.replaceAll('_', ' ')).join(', ') || 'None',
    Budget: rupees(profile.budget),
    ...(profile.address ? { Address: profile.address } : {}),
  };
  for (const [label, value] of Object.entries(rows)) {
    const line = element('div', 'profile-row');
    line.append(element('span', '', label), element('strong', '', value));
    nodes['profile-summary'].append(line);
  }
  nodes['account-button'].textContent = state.token ? (state.demo ? 'Demo profile' : 'My profile') : 'Sign in ↗';
}

function renderCart(cart) {
  state.cart = cart;
  nodes.cart.replaceChildren();
  if (!cart?.items.length) {
    const empty = element('div', 'cart-empty');
    const bag = element('div', 'bag');
    bag.setAttribute('aria-hidden', 'true');
    empty.append(bag, element('strong', '', 'Nothing in your cart yet'), element('p', '', 'Ask Genie for a dish to get started.'));
    nodes.cart.append(empty);
    return;
  }
  nodes.cart.append(element('p', 'cart-restaurant', cart.restaurant.name + ' · ' + cart.restaurant.cuisine));
  for (const item of cart.items) {
    const line = element('div', 'cart-line');
    const description = element('div');
    description.append(element('strong', '', item.name),
      element('small', '', item.quantity + ' × ' + rupees(item.price) + ' · Spice ' + item.spice_level + '/5'));
    line.append(description, element('strong', '', rupees(item.line_total)));
    nodes.cart.append(line);
  }
  const total = element('div', 'cart-total');
  total.append(element('span', '', 'Total'), element('span', '', rupees(cart.total)));
  nodes.cart.append(total, element('p', 'cart-meta', 'About ' + cart.eta_minutes + ' min · Budget ' + rupees(cart.budget)),
    button('Preview checkout', 'primary-button', () => send('checkout')));
}

function addMessage(role, text) {
  const message = element('div', 'message ' + role);
  const content = element('div', '', text);
  message.append(content);
  nodes.messages.append(message);
  scrollChat();
  return { message, content };
}
function scrollChat() { nodes.messages.scrollTop = nodes.messages.scrollHeight; }

function renderOrderList(container, orders, emptyMessage) {
  container.replaceChildren();
  if (!orders.length) {
    if (emptyMessage) container.append(element('p', 'order-empty', emptyMessage));
    return;
  }
  for (const order of orders) {
    const card = element('section', 'order-card');
    card.append(element('strong', '', order.cart.restaurant.name + ' · ' + rupees(order.cart.total)));
    card.append(element('p', '', statuses[order.status] + ' · #' + order.order_id.slice(0, 8).toUpperCase()));
    const stage = stages.indexOf(order.status);
    if (stage >= 0) {
      const timeline = element('ol', 'timeline');
      timeline.setAttribute('aria-label', 'Delivery progress');
      stages.forEach((status, index) => {
        const tick = element('li', index <= stage ? 'complete' : '');
        tick.append(element('span', 'sr-only', statuses[status]));
        if (index === stage) tick.setAttribute('aria-current', 'step');
        timeline.append(tick);
      });
      card.append(timeline);
    }
    if (order.can_cancel) {
      card.append(button('Cancel order', 'text-button', async event => {
        event.currentTarget.disabled = true;
        historyError = '';
        try {
          const result = await json('/api/orders/' + encodeURIComponent(order.order_id) + '/cancel', { method: 'POST' });
          rememberOrder(result.order);
          showNotice('Order cancelled.');
        } catch (error) {
          if (nodes['orders-dialog'].open) {
            historyError = error.message;
            renderOrders();
          } else {
            showNotice(error.message);
          }
          await refreshOrders().catch(() => {});
        }
      }));
    }
    container.append(card);
  }
}

function renderOrders() {
  const orders = [...state.orders.values()].sort((a, b) => b.placed_at.localeCompare(a.placed_at));
  const emptyMessage = 'You haven’t placed an order yet.';
  renderOrderList(nodes['order-list'], orders, emptyMessage);
  if (!nodes['orders-dialog'].open) return;

  nodes['orders-sign-in'].hidden = Boolean(state.token);
  nodes['reorder-last'].hidden = !state.token || !orders.some(order => order.status !== 'CANCELLED');
  nodes['refresh-history'].hidden = !state.token;
  nodes['refresh-history'].disabled = historyLoading;
  const status = state.token ? historyError || (historyLoading ? 'Loading orders…' : '') : '';
  nodes['orders-status'].textContent = status;
  nodes['orders-status'].hidden = !status;
  nodes['orders-status'].classList.toggle('error', Boolean(historyError));
  renderOrderList(nodes['orders-history'], orders,
    state.token ? (status ? '' : emptyMessage) : 'Sign in to see your order history.');
}

function rememberOrder(order, fromStream = false) {
  const last = state.orders.get(order.order_id);
  state.orders.set(order.order_id, order);
  nodes['order-panel'].hidden = false;
  renderOrders();
  if (fromStream && last && last.status !== order.status && !nodes.chat.hidden) {
    addMessage('assistant', 'Order update · ' + statuses[order.status] + '.');
  }
}

function renderApprovals() {
  nodes['approval-banner'].hidden = state.approvals.length === 0;
  nodes['approval-list'].hidden = state.approvals.length === 0;
  nodes['approval-list'].replaceChildren();
  for (const approval of state.approvals) {
    const card = element('section', 'order-card');
    card.append(element('h3', '', 'External order approval'),
      element('p', '', approval.cart.restaurant.name),
      element('p', '', approval.cart.items.map(item => item.quantity + ' × ' + item.name).join(', ')),
      element('strong', '', rupees(approval.cart.total) + ' · About ' + approval.cart.eta_minutes + ' min'),
      element('p', '', 'Deliver to ' + approval.delivery_address));
    const highTotal = approval.cart.requires_extra_confirmation;
    if (highTotal) card.append(element('p', '', 'Amount over ₹2,000 · Approval ' + approval.stage + ' of 2'));
    const actions = element('div', 'preview-actions');
    const approve = highTotal && approval.stage === 1 ? 'Acknowledge total' : 'Approve and place order';
    actions.append(button(approve, 'primary-button', () => decideApproval(approval, 'approve')),
      button('Decline', 'quiet-button', () => decideApproval(approval, 'decline')));
    for (const action of actions.children) action.disabled = approvalInFlight;
    card.append(actions);
    nodes['approval-list'].append(card);
  }
}

async function refreshApprovals() {
  const token = state.token;
  if (!token || state.scope !== 'web' || approvalInFlight) return;
  const { approvals } = await json('/api/orders/approvals');
  if (state.token !== token || approvalInFlight) return;
  if (JSON.stringify(approvals) === JSON.stringify(state.approvals)) return;
  state.approvals = approvals;
  renderApprovals();
}

async function decideApproval(approval, decision) {
  if (approvalInFlight) return;
  approvalInFlight = true;
  historyError = '';
  renderApprovals();
  renderOrders();
  try {
    const result = await json('/api/orders/approvals/' + encodeURIComponent(approval.confirmation_id), {
      method: 'POST', body: { decision, stage: approval.stage },
    });
    state.approvals = result.approval ? [result.approval] : [];
    if (result.order) {
      rememberOrder(result.order);
      watchOrder(result.order);
      renderCart((await json('/api/cart')).cart);
    }
  } catch (error) {
    historyError = error.message;
  } finally {
    approvalInFlight = false;
    renderApprovals();
    renderOrders();
    await refreshApprovals().catch(() => {});
  }
}

function watchOrder(order) {
  if (!order || ['DELIVERED', 'CANCELLED'].includes(order.status) || activeWatch?.id === order.order_id) return;
  activeWatch?.controller.abort();
  const controller = new AbortController();
  activeWatch = { id: order.order_id, controller };
  const watch = async () => {
    try {
      const response = await request('/api/orders/' + encodeURIComponent(order.order_id) + '/events', { signal: controller.signal });
      await readEvents(response, (kind, data) => { if (kind === 'order') rememberOrder(data.order, true); });
    } catch (error) {
      if (!controller.signal.aborted) {
        showNotice('Live tracking disconnected. Use Refresh to reconnect.');
      }
    } finally {
      if (activeWatch?.controller === controller) activeWatch = undefined;
    }
  };
  void watch();
}
async function refreshOrders() {
  const token = state.token;
  if (!token) return;
  const { orders } = await json('/api/orders');
  if (token !== state.token) return;
  state.orders = new Map(orders.map(order => [order.order_id, order]));
  renderOrders();
  if (orders.length) nodes['order-panel'].hidden = false;
  watchOrder(orders.find(order => !['DELIVERED', 'CANCELLED'].includes(order.status)));
}

async function refreshOrderHistory() {
  const token = state.token;
  if (!token || historyLoading) return;
  historyError = '';
  historyLoading = true;
  renderOrders();
  try {
    await Promise.all([refreshOrders(), refreshApprovals()]);
  } catch (error) {
    if (token === state.token) historyError = error.message;
  } finally {
    historyLoading = false;
    renderOrders();
  }
}

function setSession(token, { demo = false, profile = null, scope = null } = {}) {
  activeWatch?.controller.abort();
  activeWatch = undefined;
  state.token = token;
  state.demo = demo;
  state.profile = profile;
  state.scope = scope;
  state.orders.clear();
  state.approvals = [];
  historyError = '';
  if (token) {
    sessionStorage.setItem('twiggy_session', token);
    sessionStorage.setItem('twiggy_demo', demo ? '1' : '0');
  } else {
    sessionStorage.removeItem('twiggy_session');
    sessionStorage.removeItem('twiggy_demo');
  }
  nodes['order-panel'].hidden = true;
  renderProfile();
  renderCart(null);
  renderOrders();
  renderApprovals();
}

async function demoSession(profile = defaultProfile) {
  const result = await json('/api/auth/demo', { method: 'POST', body: profile });
  setSession(result.token, { demo: true, profile: result.profile, scope: result.scope });
}

function showChat() {
  nodes.welcome.hidden = true;
  nodes.chat.hidden = false;
}
function resetChat() {
  voice.clear();
  nodes['interpreter-status'].hidden = true;
  nodes.messages.replaceChildren();
  nodes.welcome.hidden = false;
  nodes.chat.hidden = true;
}

function makeTrace() {
  const trace = element('details', 'trace');
  trace.open = true;
  const summary = element('summary', '', 'Tool activity');
  const list = element('ul');
  trace.append(summary, list);
  const entries = new Map();
  return event => {
    if (!trace.isConnected) nodes.messages.append(trace);
    if (event.phase === 'start') {
      const line = element('li', '', event.name + ' · running');
      entries.set(event.name, line);
      list.append(line);
    } else {
      const line = entries.get(event.name);
      if (line) line.textContent = event.name + ' · ' + event.summary + ' · ' + event.duration_ms + ' ms';
    }
    summary.textContent = 'Tool activity · ' + list.children.length;
    scrollChat();
  };
}

function showPreviewControls(reply, target) {
  const actions = element('div', 'preview-actions');
  const extra = reply.preview.cart.requires_extra_confirmation && reply.preview.stage === 1;
  actions.append(button(extra ? 'Yes, acknowledge total' : 'Yes, place order', 'primary-button', () => send('yes')),
    button('Keep editing', 'quiet-button', () => send('no thanks')));
  target.append(actions);
}

async function send(raw) {
  const message = raw.trim();
  if (!message || state.running) return;
  if (!state.token && !state.evalEnabled) { setDialog('login'); return; }
  voice.clear();
  nodes['interpreter-status'].hidden = true;
  state.running = true;
  nodes.send.disabled = true;
  showChat();
  nodes.message.value = '';
  for (const old of nodes.messages.querySelectorAll('.preview-actions')) old.remove();
  addMessage('user', message);
  const trace = makeTrace();
  let answer;
  let completed = false;
  try {
    if (!state.token) await demoSession();
    const interpreter = nodes['interpreter-control'].hidden ? undefined : nodes.interpreter.value;
    const response = await request('/api/chat', { method: 'POST', body: { message, interpreter } });
    await readEvents(response, (kind, data) => {
      if (kind === 'tool') trace(data);
      if (kind === 'interpretation' && ['model', 'fallback'].includes(data.mode)) {
        nodes['interpreter-status'].textContent = data.mode === 'model'
          ? 'Gemini interpreted this request · ' + (data.latency_ms / 1000).toFixed(1) + ' s'
          : 'Gemini couldn’t interpret this request. Genie used Offline mode.';
        nodes['interpreter-status'].hidden = false;
      }
      if (kind === 'cart') renderCart(data.cart);
      if (kind === 'order') rememberOrder(data.order);
      if (kind === 'delta') {
        answer ??= addMessage('assistant', '');
        answer.content.append(document.createTextNode(data.text));
        scrollChat();
      }
      if (kind === 'reply') {
        completed = true;
        answer ??= addMessage('assistant', '');
        answer.content.textContent = data.text;
        if (data.preview) showPreviewControls(data, answer.message);
        if (data.order) { rememberOrder(data.order); watchOrder(data.order); }
        voice.speak(data.text);
        scrollChat();
      }
      if (kind === 'failure') { completed = true; addMessage('assistant', data.message); }
    });
    if (!completed) addMessage('assistant', 'The connection ended. Check the cart before trying again.');
  } catch (error) {
    addMessage('assistant', error.message);
  } finally {
    state.running = false;
    nodes.send.disabled = false;
    if (window.matchMedia('(pointer: fine)').matches) nodes.message.focus();
  }
}

function setDialog(mode) {
  const form = nodes['account-form'];
  const fields = form.elements;
  state.mode = mode;
  const editing = mode === 'profile';
  const loggingIn = mode === 'login';
  nodes['dialog-title'].textContent = { profile: 'Delivery profile', login: 'Sign in', signup: 'Create account' }[mode];
  nodes['auth-tabs'].hidden = editing;
  nodes.credentials.hidden = editing;
  fields.email.required = !editing;
  fields.password.required = !editing;
  fields.password.autocomplete = mode === 'signup' ? 'new-password' : 'current-password';
  nodes['profile-fields'].hidden = loggingIn;
  nodes['profile-fields'].disabled = loggingIn;
  nodes['logout-button'].hidden = !editing;
  nodes['assistant-access'].hidden = !editing || state.scope !== 'web';
  nodes['account-submit'].hidden = editing && state.scope !== 'web';
  nodes['demo-button'].hidden = editing || !state.evalEnabled;
  nodes['account-error'].textContent = '';
  nodes['account-submit'].textContent = editing ? 'Save profile' : nodes['dialog-title'].textContent;
  for (const tab of nodes['auth-tabs'].querySelectorAll('[data-mode]')) {
    tab.setAttribute('aria-pressed', String(tab.dataset.mode === mode));
  }
  if (editing || mode === 'signup') {
    const profile = editing ? state.profile ?? defaultProfile : { ...defaultProfile, allergens: [] };
    for (const key of ['city', 'diet', 'address', 'budget']) fields[key].value = profile[key] ?? '';
    for (const key of ['lat', 'lng']) fields[key].value = profile.coordinate_source === 'address' ? profile[key] : '';
    fields.allergens.value = profile.allergens.join(', ');
  }
  if (!nodes['account-dialog'].open) nodes['account-dialog'].showModal();
}

function readProfile(form) {
  const data = new FormData(form);
  return {
    city: data.get('city'), diet: data.get('diet'), address: String(data.get('address')).trim(),
    allergens: String(data.get('allergens')).split(',').map(item => item.trim()).filter(Boolean),
    budget: Number(data.get('budget')),
    ...(data.get('lat') !== '' && { lat: Number(data.get('lat')) }),
    ...(data.get('lng') !== '' && { lng: Number(data.get('lng')) }),
  };
}

nodes.composer.addEventListener('submit', event => {
  event.preventDefault();
  void send(nodes.message.value);
});
nodes.message.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    nodes.composer.requestSubmit();
  }
});
document.querySelectorAll('[data-prompt]').forEach(node => node.addEventListener('click', () => send(node.dataset.prompt)));
nodes['account-button'].addEventListener('click', () => setDialog(state.token ? 'profile' : 'login'));
nodes['profile-button'].addEventListener('click', async () => {
  if (!state.token && state.evalEnabled) {
    try { await demoSession(); } catch (error) { showNotice(error.message); return; }
  }
  setDialog(state.token ? 'profile' : 'signup');
});
nodes['close-dialog'].addEventListener('click', () => nodes['account-dialog'].close());
nodes['account-dialog'].addEventListener('close', () => {
  nodes['assistant-token'].value = '';
  nodes['assistant-credential'].hidden = true;
  nodes['assistant-status'].textContent = '';
});
nodes['assistant-url'].value = location.origin + '/mcp';
nodes['create-assistant-token'].addEventListener('click', async event => {
  const control = event.currentTarget;
  control.disabled = true;
  try {
    const { token } = await json('/api/auth/assistant-tokens', { method: 'POST' });
    nodes['assistant-token'].value = token;
    nodes['assistant-credential'].hidden = false;
    nodes['assistant-token'].select();
    nodes['assistant-status'].textContent = 'Copy this token to your assistant. It expires in seven days.';
  } catch (error) {
    nodes['assistant-status'].textContent = error.message;
  } finally { control.disabled = false; }
});
nodes['revoke-assistant-tokens'].addEventListener('click', async () => {
  try {
    await request('/api/auth/assistant-tokens', { method: 'DELETE' });
    nodes['assistant-token'].value = '';
    nodes['assistant-credential'].hidden = true;
    nodes['assistant-status'].textContent = 'Assistant tokens revoked.';
  } catch (error) { nodes['assistant-status'].textContent = error.message; }
});
nodes['auth-tabs'].addEventListener('click', event => {
  if (event.target.dataset.mode) setDialog(event.target.dataset.mode);
});
nodes['demo-button'].addEventListener('click', async () => {
  try {
    await demoSession(state.mode === 'signup' ? readProfile(nodes['account-form']) : defaultProfile);
    nodes['account-dialog'].close();
    resetChat();
  } catch (error) {
    nodes['account-error'].textContent = error.message;
  }
});
nodes['account-form'].addEventListener('submit', async event => {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  const profile = state.mode === 'login' ? null : readProfile(event.currentTarget);
  nodes['account-submit'].disabled = true;
  nodes['account-error'].textContent = '';
  try {
    if (state.mode === 'profile') {
      const saved = await json('/api/profile', { method: 'PUT', body: profile });
      state.profile = saved.profile;
      renderProfile();
      renderCart((await json('/api/cart')).cart);
      for (const old of nodes.messages.querySelectorAll('.preview-actions')) old.remove();
      showNotice('Profile updated. Preview any cart again.');
    } else {
      const body = { email: data.get('email'), password: data.get('password'),
        ...(state.mode === 'signup' && { profile }) };
      const result = await json('/api/auth/' + state.mode, { method: 'POST', body });
      setSession(result.token, { profile: result.profile, scope: result.scope });
      resetChat();
      renderCart((await json('/api/cart')).cart);
      await refreshOrders();
    }
    nodes['account-dialog'].close();
  } catch (error) {
    nodes['account-error'].textContent = error.message;
  } finally { nodes['account-submit'].disabled = false; }
});
nodes['logout-button'].addEventListener('click', async () => {
  try {
    await request('/api/auth/logout', { method: 'POST' });
    setSession(null);
    nodes['account-dialog'].close();
    resetChat();
  } catch (error) { nodes['account-error'].textContent = error.message; }
});
function openOrders() {
  historyError = '';
  nodes['orders-dialog'].showModal();
  renderApprovals();
  renderOrders();
  void refreshOrderHistory();
}
nodes['orders-button'].addEventListener('click', openOrders);
nodes['review-approval'].addEventListener('click', openOrders);
nodes['close-orders'].addEventListener('click', () => nodes['orders-dialog'].close());
nodes['refresh-history'].addEventListener('click', refreshOrderHistory);
nodes['reorder-last'].addEventListener('click', () => {
  if (state.running) return;
  nodes['orders-dialog'].close();
  void send('reorder my last order');
});
nodes['orders-sign-in'].addEventListener('click', () => setDialog('login'));
nodes['refresh-orders'].addEventListener('click', () => refreshOrders().catch(error => showNotice(error.message)));
nodes['new-chat'].addEventListener('click', async () => {
  if (state.running) return;
  try {
    if (state.token) await request('/api/chat', { method: 'DELETE' });
    resetChat();
  } catch (error) { showNotice(error.message); }
});

async function initialize() {
  try {
    const catalog = await json('/api/catalog');
    state.evalEnabled = catalog.eval_enabled;
    nodes['interpreter-control'].hidden = !catalog.gemini;
    nodes.interpreter.value = catalog.interpreter === 'offline' ? 'offline' : 'gemini';
    voice.enableRecording(catalog.voice_transcription);
    if (state.token) {
      const [profile, cart] = await Promise.all([json('/api/profile'), json('/api/cart')]);
      state.profile = profile.profile;
      state.scope = profile.scope;
      renderProfile();
      renderCart(cart.cart);
      await Promise.all([refreshOrders(), refreshApprovals()]);
    }
  } catch (error) { showNotice(error.message); }
}
void initialize();
setInterval(() => {
  if (!document.hidden) void refreshApprovals().catch(() => {});
}, 8000);
