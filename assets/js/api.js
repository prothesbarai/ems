// >>> Talks to the Go API, but gives back data in the same shape as the old Apps Script
// const API_BASE = 'http://localhost:5000/api/'; // >> For Local
const API_BASE = 'https://kali.tail08f16a.ts.net/api/'; // >> For Github

async function req(path, body, token) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token;
  const x = await fetch(API_BASE + path, { method: 'POST', headers: h, body: JSON.stringify(body || {}) });
  const r = await x.json().catch(() => ({}));
  // >>> 401 on a protected API = login time is over
  if (x.status === 401 && token) return { error: 'SESSION' };
  if (!x.ok || !r.success) return { error: r.message || 'Request failed (' + x.status + ')' };
  return { data: r.data };
}

// >>> Read all pages of a big list
async function all(get, path, key) {
  const sep = path.includes('?') ? '&' : '?';
  let out = [], page = 1, d;
  do {
    d = await get(path + sep + 'limit=200&page=' + page++);
    out = out.concat(d[key]);
  } while (d[key].length && out.length < d.total);
  return out;
}

const attRow = r => Object.assign({}, r, { late: r.late == null ? '' : r.late });
const holidayRow = h => ({ date: h.date, email: '*', status: 'Holiday', remarks: h.remarks, inTime: '', outTime: '', lunchStart: '', lunchEnd: '', late: '' });

async function loadAll(get) {
  const me = await get('me');
  me.active = true;
  const sa = me.isSuper, can = p => sa || me.perms.includes(p);
  const [users, tasks, reviews, reports, people, projectList, roles] = await Promise.all([
    get('users/list'),
    all(get, 'tasks/list', 'tasks'),
    all(get, 'reviews/list', 'reviews'),
    all(get, 'reports/list?full=1', 'reports'),
    get('reviews/people'),
    get('projects/list'),
    sa ? get('roles/list') : []
  ]);
  const emailOf = {};
  users.forEach(u => emailOf[u.id] = u.email);
  projectList.forEach(p => p.members = p.memberIds.map(i => emailOf[i]).filter(Boolean));

  let codes = [];
  for (const [kind, tab] of [['qr', 'tab_qr'], ['barcode', 'tab_barcodes']])
    if (can(tab)) codes = codes.concat(await all(get, 'codes/list?kind=' + kind, 'codes'));

  // >>> Attendance: last month + this month
  let attendance = [], attCfg = { months: {} };
  if (can('tab_attendance')) {
    const now = new Date(Date.now() + 6 * 3600000); // >>> Dhaka time
    for (const back of [1, 0]) {
      const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)).toISOString().slice(0, 7);
      const d = await get('attendance/month', { month: month });
      attendance = attendance.concat(d.records.filter(r => r.userId === me.id).map(attRow), d.holidays.map(holidayRow));
      const c = d.config;
      attCfg.months[month] = { start: c.start, end: c.end, lunchMin: c.lunchMin };
      Object.assign(attCfg, c);
    }
  }
  return {
    me, users, tasks, reviews, reports, roles, codes, attendance, attCfg,
    reviewable: people.map(p => p.email),
    projectList: can('tab_projects') ? projectList : [],
    projects: projectList.filter(p => p.active).map(p => p.name)
  };
}

async function apiCall(action, p, token) {
  // >>> get() throws, so one failed request stops the whole loading
  const get = async (path, body) => {
    const r = await req(path, body, token);
    if (r.error) throw r;
    return r.data;
  };
  try {
    if (action === 'login') {
      let otp = '', backup = '', r, ask = null, problem = '';
      for (;;) {
        r = await req('web/login', { email: p.email, password: p.password, deviceId: deviceId(), otp: otp, backupCode: backup });
        if (r.error) {
          if (r.error.startsWith('New device')) { await pendingBox(); return r; }
          if (!ask || !r.error.startsWith('Wrong or used')) return r;
          problem = r.error; // >>> keep the box open
          if (r.error.includes('backup')) backup = '';
        } else if (!r.data.step) break; // >>> token received
        else { ask = r.data; problem = ''; }
        const v = await askCode(ask, problem);
        if (!v) return { error: 'Login cancelled.' };
        if (v.startsWith('B:')) { backup = v.slice(2); otp = ''; } else otp = v;
      }
      if (r.data.backupCodes && r.data.backupCodes.length) await showBackupCodes(r.data.backupCodes, p.email);
      if (ask && ask.step === 'setup') sessionStorage.setItem('flash', 'Two-factor authentication is enabled');
      token = r.data.token;
      return { token: token, user: await get('me') };
    }
    if (action === 'init') {
      const v = (await get('version')).v;
      if (!(p && p.force) && DB.me && DB.tasks && store.get('ver') === v) return { me: DB.me }; // >>> nothing changed
      const data = await loadAll(get);
      store.set('ver', v);
      return data;
    }
    if (action === 'attMonth') {
      const v = (await get('version')).v;
      if (p.ver === v) return { same: true, ver: v };
      const d = await get('attendance/month', { month: p.month });
      const records = d.records.map(attRow).concat(d.holidays.map(holidayRow));
      return { records: records, total: records.length, ver: v, stamp: '' };
    }
    if (action === 'changePw') {
      await get('auth/change-password', p);
      return { ok: 1 };
    }
    const more = await apiMore(action, p, get);
    if (more) return more;
    await apiWrite(action, p, get);
    return { ok: 1 };
  } catch (e) {
    if (e && e.error) return e;
    throw e;
  }
}

// >>> All save / delete work. Old website sends email and names, new API wants id
async function apiWrite(action, p, get) {
  const userId = async email => ((await get('users/list')).find(u => u.email === email) || {}).id || 0;
  const projectId = async name => ((await get('projects/list')).find(x => x.name === name) || {}).id || 0;
  const roleByName = async name => (await get('roles/list')).find(r => r.name === name);
  const pick = (...keys) => Object.fromEntries(keys.map(k => [k, p[k]]));

  switch (action) {
    case 'saveTask': return get('tasks/save', Object.assign(pick('id', 'title', 'description', 'priority', 'status', 'due'),
      { assigneeId: p.assignee ? await userId(p.assignee) : 0, projectId: p.project ? await projectId(p.project) : 0 }));
    case 'taskOp': return get('tasks/op', pick('id', 'op'));
    case 'delTask': return get('tasks/delete', pick('id'));

    case 'saveProject': {
      const users = await get('users/list');
      return get('projects/save', Object.assign(pick('name', 'description', 'active'), {
        id: p.prev ? await projectId(p.prev) : 0,
        memberIds: users.filter(u => (p.members || []).includes(u.email)).map(u => u.id)
      }));
    }
    case 'delProject': return get('projects/delete', { id: await projectId(p.name) });

    case 'saveReview': return get('reviews/save', Object.assign(pick('taskId', 'comment'),
      { assigneeId: await userId(p.assignee), rating: Number(p.rating) }));
    case 'delReview': return get('reviews/delete', pick('id'));

    case 'saveReport': return get('reports/save', pick('id', 'title', 'periodStart', 'periodEnd', 'body', 'toId'));
    case 'delReport': return get('reports/delete', pick('id'));

    case 'saveRole': return get('roles/save', Object.assign(pick('name', 'description'), {
      id: ((await roleByName(p.name)) || {}).id || 0, rank: Number(p.rank), perms: p.perms.filter(x => x !== 'v2')
    }));
    case 'delRole': return get('roles/delete', { id: ((await roleByName(p.name)) || {}).id || 0 });

    case 'saveUser': {
      const users = await get('users/list'), old = users.find(u => u.email === p.email.trim().toLowerCase());
      const role = await roleByName(p.role), same = users.find(u => u.role === p.role); // >>> "Super Admin" is not in roles/list
      return get('users/save', Object.assign(pick('email', 'name', 'team', 'password', 'empId', 'designation', 'joiningDate', 'departmentId'),
        { id: old ? old.id : 0, roleId: role ? role.id : same ? same.roleId : 0, active: !!p.active }));
    }
    case 'delUser': return get('users/delete', { id: await userId(p.email) });
    case 'saveCode': return get('codes/save', pick('kind', 'type', 'title', 'payload', 'meta'));
    case 'delCode': return get('codes/delete', pick('id'));
  }
  throw { error: 'This action (' + action + ') is not available on the new server yet.' };
}

// >>> Attendance, holiday and leave. null = not one of these, apiWrite will handle it
async function apiMore(action, p, get) {
  const pick = (...keys) => Object.fromEntries(keys.map(k => [k, p[k]]));
  const userId = async email => ((await get('users/list')).find(u => u.email === email) || {}).id || 0;
  const send = async (path, body) => { await get(path, body); return { ok: 1 }; };

  switch (action) {
    case 'purgeUnlock': return send('purge/unlock', pick('code'));
    case 'purgePreview': return { counts: await get('purge/preview', pick('userId', 'from', 'to')) };
    case 'purgeRun': return send('purge/run', pick('userId', 'what', 'from', 'to', 'email'));
    case 'pfList': return { pf: await get('pf/list') };
    case 'pfPresetSave': return send('pf/preset/save', pick('id', 'name', 'basic', 'house', 'medical', 'conveyance', 'others'));
    case 'pfPresetDelete': return send('pf/preset/delete', pick('id'));
    case 'pfRateSave': return send('pf/rate/save', pick('id', 'name', 'employee', 'company'));
    case 'pfRateDelete': return send('pf/rate/delete', pick('id'));
    case 'purgePf': return send('purge/pf', pick('confirm'));
    case 'recurringList': return { rules: await get('recurring/list') };
    case 'recurringSave': return send('recurring/save', pick('id', 'title', 'projectId', 'priority', 'frequency', 'weekday', 'active', 'userIds'));
    case 'recurringDelete': return send('recurring/delete', pick('id'));
    case 'recurringRun': return { created: (await get('recurring/run')).created };
    case 'projectId': return { projectId: data.name ? await projectId(data.name) : 0 };
    case 'departments': return { departments: await get('departments/list') };
    case 'deptSave': return send('departments/save', pick('id', 'name'));
    case 'deptDelete': return send('departments/delete', pick('id'));
    case 'reportPeople': return { people: await get('reports/people') };
    case 'reportShare': return send('reports/share', pick('id', 'userIds'));
    case 'attIn': return send('attendance/in', pick('inTime'));
    case 'attOut': return send('attendance/out');
    case 'attLunch': return send('attendance/lunch-' + p.op);
    case 'attSelf': return send('attendance/self', pick('date', 'inTime', 'outTime', 'remarks'));
    case 'attEdit': return send('attendance/edit', Object.assign(pick('date', 'status', 'inTime', 'outTime', 'lunchStart', 'lunchEnd', 'remarks'),
      { userId: await userId(p.email) }));
    case 'attMark': return send('attendance/mark', Object.assign(pick('status', 'from', 'to', 'inTime', 'remarks'),
      p.email === '*' ? { everyone: true } : { userId: await userId(p.email) }));
    case 'attCfgSave': return send('attendance/office-hours', p.reset ? { month: p.month, reset: true }
      : Object.assign(pick('month', 'start', 'end'), { lunchMin: Number(p.lunchMin) }));

    case 'holidayList': return { holidays: await get('holidays/list', { year: Number(p.year) }) };
    case 'holidayAdd': return send('holidays/add', pick('from', 'to', 'remarks'));
    case 'holidayDel': return send('holidays/delete', pick('from', 'to'));

    case 'leaveData': return leaveData(p, get);
    case 'leaveApply': {
      const d = await get('leave/apply', pick('type', 'fromDate', 'toDate', 'subject', 'body', 'contact'));
      return { ok: 1, mail: d.mail, senderStatus: '' };
    }
    case 'leaveDecide': return send('leave/decide', pick('id', 'decision', 'note'));
    case 'leaveDelete': return send('leave/delete', pick('id'));
    case 'leaveCancel': return send('leave/decide', { id: p.id, decision: 'Cancelled' });
    case 'leaveTypeAdd': return send('leave/types/add', pick('name'));
    case 'leaveTypeDel': return send('leave/types/delete', pick('name'));
    case 'leaveMailSave': return send('leave/mail-settings', pick('enabled', 'to', 'cc', 'ccSelf'));
    case 'leaveMailTest': return get('leave/mail-test');
  }
  return null;
}

async function leaveData(p, get) {
  const me = await get('me'), o = await get('leave/options');
  const can = x => me.isSuper || me.perms.includes(x);
  const many = can('leave_view_all') || can('leave_approve') || can('leave_change');

  if (p && p.page) { // >>> One page of the application list
    const status = !p.status || p.status === 'all' ? '' : p.status;
    const d = await get('leave/list?page=' + p.page + '&limit=' + (p.size || 30) + '&status=' + encodeURIComponent(status));
    const total = d.counts[status || 'all'] || 0;
    return { types: o.types, apps: d.applications, counts: d.counts, many: many, total: total,
      page: d.page, size: d.limit, pages: Math.max(1, Math.ceil(total / d.limit)) };
  }

  // >>> Apply page: Gmail connect link (only if server has Google setup)
  let url = '';
  if (o.gmailAvailable && can('leave_apply')) {
    try { url = (await get('leave/gmail/connect')).url; } catch (e) {} // >>> page will open without the link
  }
  const m = o.mailSettings;
  return {
    types: o.types, mailOn: o.mailOn, many: many, apps: [],
    mail: m ? { to: m.to.join(', '), cc: m.cc.join(', '), ccSelf: m.ccSelf, enabled: m.enabled } : null,
    sender: o.gmail || me.email, senderStatus: 'owner',
    connect: { configured: !!url, connected: o.gmail, url: url }
  };
}

// >>> Each browser gets its own id. Sign out does not remove it
function deviceId() {
  let id = localStorage.getItem('bbdev');
  if (!id) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(24)), b => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('bbdev', id);
  }
  return id;
}

// >>> Shared premium box for 2FA screens
function faBox(html) {
  const o = document.createElement('div');
  o.id = 'fa';
  o.innerHTML = '<style>' +
    '#fa{position:fixed;inset:0;z-index:100;display:flex;padding:16px;overflow:auto;background:rgba(3,6,16,.86);backdrop-filter:blur(8px)}' +
    '#fa .c{margin:auto;width:100%;max-width:400px;padding:28px;border-radius:22px;background:#0f1530;border:1px solid #27315c;color:#eef1ff;text-align:center;box-shadow:0 30px 80px rgba(0,0,0,.6)}' +
    '#fa h3{margin:0 0 6px;font-size:20px;color:#fff}#fa p{margin:0 0 14px;font-size:13.5px;color:#a9b4da}' +
    '#fa .q{width:200px;margin:0 auto 14px;padding:12px;border-radius:14px;background:#fff}#fa .q svg{display:block;width:100%;height:auto}' +
    '#fa code{display:block;margin-bottom:16px;padding:9px;border-radius:10px;background:#080c1f;color:#8fe3ff;font-size:13px;word-break:break-all;user-select:all}' +
    '#fa .g{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:14px}#fa .g code{margin:0;font-size:15px}' +
    '#fa input{box-sizing:border-box;width:100%;padding:13px;border-radius:12px;border:1px solid #3a4680;background:#fff;color:#0b1020;font-size:22px;font-weight:700;letter-spacing:5px;text-align:center}' +
    '#fa input::placeholder{color:#b4bcd6}#fa .e{min-height:20px;margin:8px 0;font-size:13px;color:#ff8d8d}' +
    '#fa button{width:100%;margin-top:8px;padding:12px;border-radius:12px;border:0;cursor:pointer;font-weight:700;font-size:14px;background:#1a2248;color:#dfe4ff}' +
    '#fa button.v{background:linear-gradient(135deg,#5b4bff,#19a9f2);color:#fff}#fa button.x{background:transparent;color:#a9b4da}#fa button:disabled{opacity:.4;cursor:default}' +
    FA_SETUP_CSS + '</style><div class="c">' + html + '</div>';
  document.body.appendChild(o);
  return o;
}

// >>> Visual 3 step guide for first time 2FA setup (official store links)
const PLAY_URL = 'https://play.google.com/store/apps/details?id=com.google.android.apps.authenticator2';
const IOS_URL = 'https://apps.apple.com/app/google-authenticator/id388497605';

function faSetup(d, problem) {
  const link = 'target="_blank" rel="noopener noreferrer"';
  const pane = (n, title, sub, body) => '<div class="pn"><div class="hd"><i>' + n + '</i><div><b>' + title + '</b><span>' + sub + '</span></div></div>' + body + '</div>';
  const phone = inner => '<svg class="art" viewBox="0 0 220 120" aria-hidden="true"><circle class="rg" cx="110" cy="60" r="46"/><circle class="rg r2" cx="110" cy="60" r="46"/>' +
    '<rect x="80" y="6" width="60" height="108" rx="12" fill="#080c1f" stroke="#6f7fd0" stroke-width="2"/><rect x="99" y="11" width="22" height="4" rx="2" fill="#6f7fd0"/>' + inner + '</svg>';
  return '<button class="x" aria-label="Cancel sign in">✕</button><h3>Secure your account</h3><p>Turn on two-factor authentication in 3 quick steps</p><div class="vp">' +
    pane(1, 'Get the app', 'Google Authenticator by Google LLC',
      phone('<path d="M110 30l20 8v15c0 14-9 22-20 27-11-5-20-13-20-27V38z" fill="#5b4bff"/><path class="dl" d="M110 42v20m-8-8l8 8 8-8" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round"/><rect x="92" y="94" width="36" height="5" rx="2.5" fill="#27315c"/><rect class="ld" x="92" y="94" width="36" height="5" rx="2.5" fill="#19e0a0"/>') +
      '<a class="play" href="' + PLAY_URL + '" ' + link + '>' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#00d7fe" d="M3 2.6v18.800L12.700 12z"/><path fill="#00f076" d="M3 2.600 12.700 12l3.200-3.100L4.500 2.400C3.900 2.100 3.300 2.200 3 2.600z"/><path fill="#ffc900" d="m15.900 8.900-3.200 3.100 3.200 3.100 4-2.300c1-.600 1-1.000 0-1.600z"/><path fill="#ff3a44" d="M3 21.400c.3.400.9.500 1.500.200l11.400-6.500-3.200-3.100z"/></svg>' +
      '<span><small>GET IT ON</small>Google Play</span></a><a class="ln" href="' + IOS_URL + '" ' + link + '>Using iPhone? Get it on the App Store</a>') +
    pane(2, 'Scan the QR code', 'In the app: + then Scan a QR code',
      '<div class="q">' + CG.qrSvg(d.uri, { fg: '#000', bg: '#fff' }) + '<u></u></div><a class="ln" href="' + esc(d.uri) + '">App on this phone? Tap to add</a>' +
      '<details><summary>Can’t scan? Show setup key</summary><code>' + esc(d.secret) + '</code></details>') +
    pane(3, 'Enter the code', 'Type the 6 digits shown for this account',
      phone('<text x="110" y="52" text-anchor="middle" font-size="10" fill="#a9b4da">Your code</text><text class="num" x="110" y="70" text-anchor="middle" font-size="14" font-weight="700" fill="#8fe3ff">123 456</text><circle class="tm" cx="110" cy="92" r="8" fill="none" stroke="#19a9f2" stroke-width="3"/>') +
      '<label class="otp"><input autocomplete="one-time-code" maxlength="6" inputmode="numeric" aria-label="6 digit code">' + '<i></i>'.repeat(6) + '</label>' +
      '<div class="e">' + esc(problem || '') + '</div><button class="v">Verify and enable 2FA</button>') +
    '</div>';
}

// >>> Fills the 6 digit boxes and shrinks the box on small screens, so it never scrolls
function faSteps(o) {
  const input = o.querySelector('input'), boxes = o.querySelectorAll('.otp i'), card = o.querySelector('.c');
  const paint = () => boxes.forEach((el, i) => {
    el.textContent = input.value[i] || '';
    el.className = input.value[i] ? 'f' : i === input.value.length ? 'cur' : '';
  });
  const fit = () => {
    if (!o.isConnected) return removeEventListener('resize', fit);
    card.style.zoom = 1;
    card.style.zoom = Math.min(1, (innerHeight - 20) / card.offsetHeight);
  };
  input.addEventListener('input', () => setTimeout(paint));
  addEventListener('resize', fit);
  o.querySelector('details').ontoggle = fit;
  paint();
  fit();
  if (innerWidth > 760) input.focus({ preventScroll: true });
}

const FA_SETUP_CSS = '#fa:has(.sq){overflow:hidden;padding:10px}' +
  '#fa .c.sq{position:relative;box-sizing:border-box;flex:none;max-width:900px;padding:22px;border:1px solid transparent;' +
    'background:radial-gradient(circle at 50% 0,#1d2760,#0c1128 65%) padding-box,conic-gradient(from var(--fa),#27315c,#5b4bff,#19e0f2,#27315c 45%,#27315c) border-box;animation:faIn .5s cubic-bezier(.2,.9,.3,1.25),faSpin 5s linear infinite}' +
  '@property --fa{syntax:"<angle>";inherits:false;initial-value:0deg}' +
  '#fa .sq button.x{position:absolute;top:10px;right:10px;width:28px;height:28px;margin:0;padding:0}' +
  '#fa .vp{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}' +
  '#fa .pn{display:flex;flex-direction:column;align-items:center;min-width:0;padding:14px 10px;border-radius:18px;background:rgba(21,28,61,.75);border:1px solid #27315c;animation:faUp .55s both;transition:border-color .3s,box-shadow .3s}' +
  '#fa .pn:nth-child(2){animation-delay:.12s}#fa .pn:nth-child(3){animation-delay:.24s}#fa .pn:hover,#fa .pn:focus-within{border-color:#19a9f2;box-shadow:0 0 22px rgba(25,169,242,.3)}' +
  '#fa .hd{display:flex;align-items:center;gap:9px;align-self:stretch;text-align:left;margin-bottom:10px}#fa .hd i{flex:none;width:28px;height:28px;line-height:28px;text-align:center;border-radius:50%;background:linear-gradient(135deg,#5b4bff,#19a9f2);color:#fff;font-style:normal;font-weight:800;box-shadow:0 0 14px rgba(25,169,242,.6)}' +
  '#fa .hd b{display:block;font-size:14px;color:#fff}#fa .hd span{display:block;font-size:11px;color:#a9b4da}' +
  '#fa .art{flex:none;width:220px;height:120px}#fa .rg{fill:none;stroke:#5b4bff;transform-origin:110px 60px;animation:faRing 2.4s ease-out infinite}#fa .r2{animation-delay:1.2s}' +
  '#fa .dl{animation:faDrop 1.4s ease-in-out infinite}#fa .ld{transform-origin:92px 0;animation:faLoad 2.4s ease-in-out infinite}' +
  '#fa .num{animation:faBlink 3s infinite}#fa .tm{stroke-dasharray:50.3;animation:faTime 6s linear infinite}' +
  '#fa .play{display:inline-flex;align-items:center;gap:12px;margin-top:12px;padding:10px 26px;border-radius:14px;border:1px solid #6f7fd0;color:#fff;text-decoration:none;background:linear-gradient(110deg,#000 40%,#33407a 50%,#000 60%) 0 0/250% 100%;animation:faShine 3s linear infinite;box-shadow:0 10px 26px rgba(25,169,242,.3);transition:transform .2s}' +
  '#fa .play:hover{transform:translateY(-2px)}#fa .play svg{width:30px;height:30px}#fa .play span{text-align:left;font-size:19px;font-weight:700;line-height:1.15}#fa .play small{display:block;font-size:10px;letter-spacing:1px}' +
  '#fa .ln{margin-top:12px;font-size:12px;color:#8fe3ff}' +
  '#fa .sq details[open] code{font-size:11px;padding:5px}#fa .sq .q{position:relative;flex:none;width:160px;padding:10px;margin:4px 0 0;box-shadow:0 0 30px rgba(25,169,242,.45)}#fa .q u{position:absolute;left:6px;right:6px;top:8px;height:3px;border-radius:3px;background:#19a9f2;box-shadow:0 0 14px 4px rgba(25,169,242,.7);animation:faScan 2.2s ease-in-out infinite alternate}' +
  '#fa details{width:100%;margin-top:6px;font-size:12px;color:#a9b4da}#fa summary{cursor:pointer}#fa .sq details code{margin:6px 0 0}' +
  '#fa .otp{position:relative;display:flex;gap:5px;margin-top:8px}#fa .sq .otp input{position:absolute;inset:0;opacity:0;padding:0;letter-spacing:0}' +
  '#fa .otp i{width:34px;height:48px;line-height:48px;border-radius:12px;background:#080c1f;border:1.5px solid #3a4680;color:#fff;font-style:normal;font-size:21px;font-weight:700;pointer-events:none;transition:.2s}' +
  '#fa .otp i.f{border-color:#19a9f2;animation:faPop .25s}#fa .otp input:focus~i.cur{border-color:#8fe3ff;box-shadow:0 0 14px rgba(25,169,242,.7)}' +
  '#fa .sq .e{min-height:18px;margin:4px 0}#fa .sq .v{margin:0;flex:none}' +
  '#fa .nv{display:flex;justify-content:space-between;gap:10px;margin-top:10px}#fa .nv button{width:auto;margin:0;padding:10px 22px}#fa .nv .nx{background:linear-gradient(135deg,#5b4bff,#19a9f2);color:#fff;box-shadow:0 8px 20px rgba(60,110,255,.4)}' +
  '@keyframes faIn{from{opacity:0;transform:scale(.85)}}@keyframes faSpin{to{--fa:360deg}}@keyframes faRing{from{transform:scale(.6);opacity:.9}to{transform:scale(1.7);opacity:0}}' +
  '@keyframes faDrop{50%{transform:translateY(5px)}}@keyframes faLoad{from{transform:scaleX(0)}80%{transform:scaleX(1)}}@keyframes faShine{from{background-position:100% 0}to{background-position:-150% 0}}' +
  '@keyframes faBlink{50%{opacity:.4}}@keyframes faTime{to{stroke-dashoffset:50.3}}@keyframes faPop{50%{transform:scale(1.15)}}@keyframes faScan{to{top:calc(100% - 11px)}}' +
  '@media (max-width:760px){#fa .c.sq{max-width:400px;padding:14px}#fa .vp{grid-template-columns:1fr;gap:8px}#fa .pn{padding:10px}#fa .hd{margin-bottom:6px}#fa .art{display:none}#fa .play{margin-top:0;padding:7px 20px}#fa .sq .q{width:128px;padding:8px}#fa .ln{margin-top:6px}#fa .sq h3{font-size:17px}#fa .sq>p{display:none}#fa .otp{margin-top:0}#fa .otp i{height:40px;line-height:40px}}' +
  '@keyframes faUp{from{opacity:0;transform:translateY(24px)}}' +
  '@media (prefers-reduced-motion:reduce){#fa *{animation:none!important;transition:none!important}}';

// >>> Gives back: 6 digit code, or "B:backup code", or '' for cancel
function askCode(d, problem) {
  return new Promise(done => {
    const setup = d.step === 'setup';
    const o = faBox(setup ? faSetup(d, problem)
      : '<h3>Two-factor authentication</h3><p class="m">Type the 6 digit code from your authenticator app.</p>' +
        '<input autocomplete="one-time-code" maxlength="6" inputmode="numeric" placeholder="000000"><div class="e">' + esc(problem || '') + '</div>' +
        '<button class="v">Verify</button><button class="b">Lost your phone? Use a backup code</button><button class="x">Cancel sign in</button>');
    if (setup) { o.querySelector('.c').classList.add('sq'); faSteps(o); }
    const input = o.querySelector('input'), error = o.querySelector('.e');
    let backup = false;
    const close = v => { o.remove(); done(v); };
    const verify = () => {
      const v = input.value.trim();
      if (backup ? v.replace(/[-\s]/g, '').length === 10 : /^\d{6}$/.test(v)) close(backup ? 'B:' + v : v);
      else error.textContent = backup ? 'Type the full backup code.' : 'Type the 6 digit code.';
    };
    input.oninput = () => { if (!backup) { input.value = input.value.replace(/\D/g, ''); if (input.value.length === 6) verify(); } };
    if (!setup) o.querySelector('.b').onclick = e => {
      backup = !backup;
      input.value = ''; error.textContent = '';
      input.maxLength = backup ? 11 : 6;
      input.inputMode = backup ? 'text' : 'numeric';
      input.placeholder = backup ? 'xxxxx-xxxxx' : '000000';
      o.querySelector('.m').textContent = backup ? 'Type one of your saved backup codes. You will then get a new QR.' : 'Type the 6 digit code from your authenticator app.';
      e.target.textContent = backup ? 'Use the authenticator app' : 'Lost your phone? Use a backup code';
      input.focus();
    };
    o.querySelector('.v').onclick = verify;
    o.querySelector('.x').onclick = () => close('');
    if (!setup) input.focus(); // >>> setup: start from step 1, no auto scroll
  });
}

// >>> Shown one time. User must download or copy before going on
function showBackupCodes(codes, email) {
  return new Promise(done => {
    const text = 'Binary Box backup codes for ' + email + '\n\n' + codes.join('\n') + '\n\nThese replace all older backup codes.\n';
    const o = faBox('<h3>Save your backup codes</h3><p>If you lose your authenticator app, one of these gets you back in. They are shown only now.</p><div class="g">' +
      codes.map(c => '<code>' + esc(c) + '</code>').join('') + '</div><button class="d">Download codes</button><button class="y">Copy codes</button><button class="v" disabled>I saved them, continue</button>');
    const next = o.querySelector('.v');
    o.querySelector('.d').onclick = () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
      a.download = 'binarybox-backup-codes.txt';
      a.click();
      next.disabled = false;
    };
    o.querySelector('.y').onclick = () => navigator.clipboard.writeText(text).then(() => { next.disabled = false; toast('Copied'); });
    next.onclick = () => { o.remove(); done(); };
  });
}

// >>> Super Admin: approve / remove device, reset OTP
async function devicesForm() {
  const send = async (path, body) => {
    const r = await req(path, body, tok);
    if (r.error) throw new Error(r.error);
    return r.data;
  };
  try {
    const list = await send('devices/list');
    const rows = list.map((x, i) => '<div style="padding:10px 0;border-bottom:1px solid var(--bd)"><b>' + esc(x.name) + '</b> (' + esc(x.email) + ') - ' + (x.approved ? 'Approved' : '<b>Waiting</b>') +
      '<div style="font-size:12px;opacity:.7;word-break:break-word">' + esc(x.device) + ' | ' + esc(x.ip) + '</div>' +
      (x.approved ? '' : '<button class="s p" data-do="ok" data-i="' + i + '">Approve</button> ') +
      '<button class="s d" data-do="remove" data-i="' + i + '">Remove</button> <button class="s" data-do="otp" data-i="' + i + '">Reset OTP</button></div>').join('');
    modal('<h3>Devices and OTP</h3>' + (rows || '<p>No device yet.</p>') + '<div class="end"><button onclick="closeM()">Close</button></div>', true);
    document.querySelectorAll('#mb [data-do]').forEach(b => b.onclick = async () => {
      const x = list[b.dataset.i], what = b.dataset.do;
      if (what !== 'ok' && !confirm((what === 'otp' ? 'Reset OTP of ' : 'Remove this device of ') + x.name + '?')) return;
      try {
        if (what === 'otp') await send('users/reset-otp', { id: x.userId });
        else await send('devices/decide', { id: x.id, approve: what === 'ok' });
        toast('Done');
        paintBadge();
        devicesForm();
      } catch (e) { toast(e.message, 'err'); }
    });
  } catch (e) { toast(e.message, 'err'); }
}

// >>> Password was right, but this new browser needs admin approval
function pendingBox() {
  return new Promise(done => {
    const step = (cls, icon, name, note) => '<div class="s ' + cls + '"><i><span>' + icon + '</span></i><b>' + name + '</b><small>' + note + '</small></div>';
    const o = faBox('<style>' +
      '#fa .f{display:flex;align-items:flex-start;margin:6px 0 20px}#fa .s{width:86px;flex:none}' +
      '#fa .s i{display:flex;align-items:center;justify-content:center;width:62px;height:62px;margin:0 auto 8px;border-radius:50%;font-style:normal;font-size:28px;background:#1a2248;border:3px solid #2c376b}' +
      '#fa .s b{display:block;font-size:13px;color:#fff}#fa .s small{display:block;font-size:11.5px;color:#a9b4da}' +
      '#fa .ok i{background:#12a36d;border-color:#35d69a;color:#fff;animation:pop .5s ease-out}' +
      '#fa .wait i{background:#3a2d0b;border-color:#ffb020;animation:ring 1.4s ease-out infinite}#fa .wait span{display:block;animation:flip 2s ease-in-out infinite}#fa .wait b{color:#ffcc5c}' +
      '#fa .lock{opacity:.45}' +
      '#fa .l{position:relative;flex:1;height:4px;margin-top:32px;border-radius:4px;background:#2c376b}#fa .l.g{background:#35d69a}' +
      '#fa .l.g em{position:absolute;top:-4px;width:12px;height:12px;border-radius:50%;background:#fff;box-shadow:0 0 10px #35d69a;animation:go 1.4s linear infinite}' +
      '#fa .big{padding:12px;border-radius:14px;background:#2b2109;border:1px solid #ffb020;color:#ffe2a3;font-size:15px;line-height:1.7}' +
      '@keyframes pop{0%{transform:scale(.3)}70%{transform:scale(1.15)}}' +
      '@keyframes ring{0%{box-shadow:0 0 0 0 rgba(255,176,32,.6)}100%{box-shadow:0 0 0 18px rgba(255,176,32,0)}}' +
      '@keyframes flip{0%,30%{transform:rotate(0)}70%,100%{transform:rotate(180deg)}}' +
      '@keyframes go{from{left:0}to{left:calc(100% - 12px)}}' +
      '@media (prefers-reduced-motion:reduce){#fa .c *{animation:none!important}}' +
      '</style><h3>Admin Approval Required</h3><p>Waiting for admin approval</p>' +
      '<div class="f">' + step('ok', '✓', 'You', 'Password correct') + '<div class="l g"><em></em></div>' +
      step('wait', '⏳', 'Admin', 'Approval pending') + '<div class="l"></div>' + step('lock', '🔒', 'Login', 'Still locked') + '</div>' +
      '<div class="big">📞 <b>Please call or message the Admin now.</b><br>After the Admin approves your request, click <b>Sign in</b> again.</div>' +
      '<button class="v">Got it</button>');
    o.querySelector('.v').onclick = () => { o.remove(); done(); };
  });
}

// >>> Red number: how many people wait for approval (Super Admin only)
async function paintBadge() {
  try {
    if (!tok || !me || !isSA()) return;
    const r = await req('devices/list', {}, tok);
    if (r.error) return;
    const count = new Set(r.data.filter(x => !x.approved).map(x => x.userId)).size;
    document.querySelectorAll('aside nav a[onclick^="devicesForm"], .mtop button').forEach(el => {
      let b = el.querySelector('.dvb');
      if (!count) { if (b) b.remove(); return; }
      if (!b) {
        b = document.createElement('span');
        b.className = 'dvb';
        b.style.cssText = 'display:inline-block;min-width:18px;margin-left:auto;padding:0 5px;border-radius:9px;background:#ff4d4f;color:#fff;font:700 11px/18px sans-serif;text-align:center';
        el.appendChild(b);
      }
      if (b.textContent !== String(count)) b.textContent = count;
    });
  } catch (e) {}
}
setTimeout(paintBadge, 1200);
setInterval(paintBadge, 20000); // >>> check again every 20 second