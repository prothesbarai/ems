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

    case 'saveReport': return get('reports/save', pick('id', 'title', 'periodStart', 'periodEnd', 'body'));
    case 'delReport': return get('reports/delete', pick('id'));

    case 'saveRole': return get('roles/save', Object.assign(pick('name', 'description'), {
      id: ((await roleByName(p.name)) || {}).id || 0, rank: Number(p.rank), perms: p.perms.filter(x => x !== 'v2')
    }));
    case 'delRole': return get('roles/delete', { id: ((await roleByName(p.name)) || {}).id || 0 });

    case 'saveUser': {
      const users = await get('users/list'), old = users.find(u => u.email === p.email.trim().toLowerCase());
      const role = await roleByName(p.role), same = users.find(u => u.role === p.role); // >>> "Super Admin" is not in roles/list
      return get('users/save', Object.assign(pick('email', 'name', 'team', 'password', 'empId', 'designation', 'joiningDate'),
        { id: old ? old.id : 0, roleId: role ? role.id : same ? same.roleId : 0, active: !!p.active }));
    }
    case 'delUser': return get('users/delete', { id: await userId(p.email) });
    case 'saveCode': return get('codes/save', pick('kind', 'type', 'title', 'payload', 'meta'));
    case 'delCode': return get('codes/delete', pick('id'));
  }
  throw { error: 'এই কাজটা (' + action + ') এখনো নতুন server-এ যুক্ত হয়নি।' };
}

// >>> Attendance, holiday and leave. null = not one of these, apiWrite will handle it
async function apiMore(action, p, get) {
  const pick = (...keys) => Object.fromEntries(keys.map(k => [k, p[k]]));
  const userId = async email => ((await get('users/list')).find(u => u.email === email) || {}).id || 0;
  const send = async (path, body) => { await get(path, body); return { ok: 1 }; };

  switch (action) {
    case 'attIn': return send('attendance/in');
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
    '</style><div class="c">' + html + '</div>';
  document.body.appendChild(o);
  return o;
}

// >>> Gives back: 6 digit code, or "B:backup code", or '' for cancel
function askCode(d, problem) {
  return new Promise(done => {
    const setup = d.step === 'setup';
    const o = faBox('<h3>' + (setup ? 'Enable two-factor authentication' : 'Two-factor authentication') + '</h3>' +
      (setup
        ? '<p>Scan this QR with any authenticator app, then type the 6 digit code.</p><div class="q">' + CG.qrSvg(d.uri, { fg: '#000', bg: '#fff' }) + '</div><p>Cannot scan? Add this key in the app:</p><code>' + esc(d.secret) + '</code>'
        : '<p class="m">Type the 6 digit code from your authenticator app.</p>') +
      '<input autocomplete="one-time-code" maxlength="6" inputmode="numeric" placeholder="000000"><div class="e">' + esc(problem || '') + '</div>' +
      '<button class="v">' + (setup ? 'Verify and enable 2FA' : 'Verify') + '</button>' +
      (setup ? '' : '<button class="b">Lost your phone? Use a backup code</button>') + '<button class="x">Cancel sign in</button>');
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
    input.focus();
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

// >>> Help to install the authenticator app (official store links)
const APP_HELP = '<div style="text-align:left;margin:0 0 14px;padding:12px 14px;border-radius:12px;background:#151c3d;font-size:13px;color:#dfe4ff;line-height:1.7">' +
  '<b>1.</b> Install <b>Google Authenticator</b> (official app by Google LLC).<br>' +
  '<a href="https://play.google.com/store/apps/details?id=com.google.android.apps.authenticator2" target="_blank" rel="noopener noreferrer" style="display:inline-block;margin:6px 6px 6px 0;padding:7px 12px;border-radius:9px;background:#01875f;color:#fff;text-decoration:none;font-weight:700">▶ Google Play</a>' +
  '<a href="https://apps.apple.com/app/google-authenticator/id388497605" target="_blank" rel="noopener noreferrer" style="display:inline-block;margin:6px 0;padding:7px 12px;border-radius:9px;background:#000;color:#fff;text-decoration:none;font-weight:700">App Store (iPhone)</a><br>' +
  '<b>2.</b> Open the app, press <b>+</b>, then <b>Scan a QR code</b>.<br><b>3.</b> Type the 6 digit code from the app below.</div>';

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