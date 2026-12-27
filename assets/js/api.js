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
      const r = await req('web/login', { email: p.email, password: p.password });
      if (r.error) return r;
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