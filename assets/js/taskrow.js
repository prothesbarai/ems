/* one task row with its timer buttons: used by the Tasks page and the Dashboard */
const sv = (d, z) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" width="' + (z || 15) + '" height="' + (z || 15) + '">' + d + '</svg>';
const I = { search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>', pen: '<path d="M4 20l1-4L16 5l3 3L8 19z"/>', edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>', trash: '<path d="M5 7h14M10 11v6M14 11v6M7 7l1 13h8l1-13M9 7V4h6v3"/>', play: '<path d="M7 5l12 7-12 7z"/>', pause: '<path d="M8 5v14M16 5v14"/>', check: '<path d="M5 12l5 5 9-10"/>', undo: '<path d="M4 9h11a5 5 0 010 10H8M4 9l4-4M4 9l4 4"/>', clock: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>', user: '<circle cx="12" cy="8" r="4"/><path d="M4 20c0-4 3.6-6 8-6s8 2 8 6"/>', cal: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>', flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>', lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 018 0v3"/>' };
function row(x, n) {
  const run = !!x.startedAt, st = x.status, cl = run ? 'run' : st === 'Done' ? 's-done' : st === 'Blocked' ? 's-block' : st === 'Review' ? 's-review' : st === 'In Progress' ? 's-prog' : 's-todo';
  const canOp = can('tasks_edit_all') || (x.assignee === me.email && can('tasks_status_own')), secs = spentSecs(x), b = (o, tip, ic) => '<button class="ia" title="' + tip + '" aria-label="' + tip + '" onclick="op(\'' + x.id + '\',\'' + o + '\')">' + sv(ic, 18) + '</button>';
  const who2 = can('tasks_view_all') || x.assignee !== me.email;
  return '<div class="tk ' + cl + '"><div class="tn">' + n + '</div><div><div class="ttl">' + (x.project ? '<b>' + esc(x.project) + '</b>::' : '') + esc(x.title) + '</div>' + (x.description ? '<div class="tp-d">' + esc(x.description) + '</div>' : '') +
    '<div class="meta">' + (who2 ? '<span class="it">' + sv(I.user) + esc(nm(x.assignee)) + '</span>' : '') + '<span class="pill ' + (run ? '' : cls(st)) + '">' + (run ? '<span class="live"></span>Running' : esc(st)) + '</span>' +
    '<span class="it">' + sv(I.cal) + esc(stamp(x.createdAt)) + (x.completedAt ? ' - ' + esc(stamp(x.completedAt)) : '') + '</span>' +
    (secs || run ? '<span class="tm" data-id="' + x.id + '"' + (run ? ' data-run="1" data-b="' + (Number(x.spent) || 0) + '" data-s="' + esc(x.startedAt) + '"' : '') + ' title="Time spent">' + (run ? hms(secs) : human(secs)) + '</span>' : '') +
    (x.due ? '<span class="it' + (late(x) ? ' late' : '') + '">' + sv(I.flag) + 'Due ' + esc(x.due) + '</span>' : '') + (x.priority === 'High' || x.priority === 'Urgent' ? '<span class="pill ' + cls(x.priority) + '">' + esc(x.priority) + '</span>' : '') + '</div></div>' +
    '<div class="acts2">' + (canOp ? (run ? b('pause', 'Pause', I.pause) : st === 'Done' ? (can('tasks_reopen') ? b('reopen', 'Reopen', I.undo) : '<span class="ia lk" title="Completed. Only the Super Admin can reopen this task.">' + sv(I.lock, 17) + '</span>') : b('start', 'Start timer', I.play)) + (st !== 'Done' ? b('done', 'Mark complete', I.check) : '') : '') +
    (can('tasks_edit_all') ? '<button class="ia" title="Edit" aria-label="Edit" onclick="taskForm(\'' + x.id + '\')">' + sv(I.edit, 18) + '</button>' : '') +
    (can('tasks_delete') ? '<button class="ia d" title="Delete" aria-label="Delete" onclick="delTask(\'' + x.id + '\')">' + sv(I.trash, 18) + '</button>' : '') + '</div></div>';
}
/* the running timer ticks every second */
function startTick() {
  if (window.__tick) return;
  window.__tick = setInterval(() => document.querySelectorAll('.tm[data-run]').forEach(e => { e.textContent = hms((+e.dataset.b || 0) + Math.max(0, Math.round((Date.now() - new Date(e.dataset.s).getTime()) / 1000))); }), 1000);
}
/* start / pause / complete / reopen: the screen changes first, the server keeps the real clock */
function op(id, o) {
  const t = tasks.find(x => x.id === id), now = new Date().toISOString(), el = x => Math.max(0, Math.round((Date.now() - new Date(x.startedAt).getTime()) / 1000));
  const local = () => {
    const sp = (Number(t.spent) || 0) + (t.startedAt ? el(t) : 0);
    if (o === 'start') { tasks.filter(x => x.assignee === t.assignee && x.startedAt && x.id !== t.id).forEach(x => { x.spent = (Number(x.spent) || 0) + el(x); x.startedAt = ''; }); t.status = 'In Progress'; t.startedAt = t.startedAt || now; t.completedAt = ''; }
    else if (o === 'pause') { t.startedAt = ''; t.spent = sp; } else if (o === 'done') { t.status = 'Done'; t.startedAt = ''; t.spent = sp; t.completedAt = now; } else if (o === 'reopen') { t.status = 'To Do'; t.startedAt = ''; t.completedAt = ''; }
  };
  act(() => call('taskOp', { id: id, op: o }), { start: 'Timer started', pause: 'Paused', done: 'Task completed', reopen: 'Task reopened' }[o], local);
}
function taskForm(id) {
  const t = tasks.find(x => x.id === id) || { status: 'To Do', priority: 'Medium', assignee: me.email, project: '' };
  const any = isSA() || can('tasks_assign_others'), pick = users.filter(u => u.active && (any || u.email === me.email || u.email === t.assignee)), pj = projects.indexOf(t.project) < 0 && t.project ? [t.project].concat(projects) : projects;
  const locked = t.status === 'Done' && !(isSA() || can('tasks_reopen'));
  modal('<h3>' + (id ? 'Edit task' : 'New task') + '</h3><label>Title</label><input id="t1" value="' + esc(t.title) + '">' +
    (pj.length ? '<label>Project</label><select id="t7"><option value="">Select project</option>' + pj.map(p => '<option ' + (p === t.project ? 'selected' : '') + '>' + esc(p) + '</option>').join('') + '</select>' : '') +
    '<label>Description <span class="mu">(optional)</span></label><textarea id="t2" placeholder="Add more detail if it helps">' + esc(t.description) + '</textarea>' +
    '<label>Assign to' + (any ? '' : ' <span class="mu">(you can only assign tasks to yourself)</span>') + '</label><select id="t3" data-people' + (pick.length < 2 ? ' disabled' : '') + '>' + pick.map(u => '<option value="' + esc(u.email) + '" ' + (u.email === t.assignee ? 'selected' : '') + '>' + esc(u.email === me.email ? u.name + ' (me)' : u.name + ' (' + u.role + ')') + '</option>').join('') + '</select>' +
    '<div class="row"><div><label>Priority</label>' + sel('t4', PRIO, t.priority) + '</div><div><label>Status' + (locked ? ' <span class="mu">(completed, locked)</span>' : '') + '</label>' + (locked ? sel('t5', STATUS, t.status).replace('<select id="t5"', '<select id="t5" disabled') : sel('t5', STATUS, t.status)) + '</div></div>' +
    '<label>Due date</label><input id="t6" type="date" value="' + esc(t.due) + '"><div class="end"><button onclick="closeM()">Cancel</button><button class="p" id="sv">Save task</button></div>');
  $('#sv').onclick = () => { if (!val('t1').trim()) { $('#me').textContent = 'Title is required.'; return; } if (pj.length && !val('t7')) { $('#me').textContent = 'Select a project.'; return; } submit('saveTask', { id: id, title: val('t1'), project: pj.length ? val('t7') : '', description: val('t2'), assignee: val('t3'), priority: val('t4'), status: val('t5'), due: val('t6') }, id ? 'Task updated' : 'Task created'); };
}
async function delTask(id) { if (await ask('Delete this task?', 'Delete', true)) act(() => call('delTask', { id: id }), 'Task deleted', () => { tasks = tasks.filter(x => x.id !== id); }); }
