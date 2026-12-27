# >>> Run one time inside the "ems" folder: python3 apply_ui_security.py
import glob, re, sys

def read(p): return open(p, encoding='utf-8', newline='').read().replace('\r\n', '\n')
files = {p: read(p) for p in ['assets/js/core.js', 'assets/js/api.js', 'assets/js/leave.js', 'assets/css/style.css', 'index.html'] + glob.glob('pages/*.html')}
if 'Content-Security-Policy' in files['index.html']: sys.exit('Already applied.')

def sub(path, pattern, new, flags=re.M):
    files[path], n = re.subn(pattern, lambda m: new, files[path], count=1, flags=flags)
    if not n: print('NOT FOUND in', path, ':', pattern[:50])

core, api, css = 'assets/js/core.js', 'assets/js/api.js', 'assets/css/style.css'

# >>> 1. Remove old Google Sheet code
sub(core, r"^/\* =+ Apps Script Web app URL.*$", "if (window.top !== window.self) window.top.location = window.self.location.href; // >>> no one can show this site inside a frame")
sub(core, r"^const DELTA_KEYS = .*\n", "")
sub(core, r"^const READ_ONLY = .*$", "const READ_ONLY = ['login', 'init', 'attMonth', 'leaveData', 'holidayList'];")
sub(core, r"let DB = \{ me: null, vers: \{\} \}, PENDING = \{\}, filling = false;", "let DB = { me: null };")
sub(core, r"^function cvNow\(\)[\s\S]*?(?=^/\* ---- pagination)", """function merge(r) { if (!r) return; DB.me = r.me || DB.me; LISTS.forEach(k => { if (r[k] !== undefined) DB[k] = r[k]; }); }
function persist() {
  if (DB.me && !store.set('cache', JSON.stringify({ u: DB.me.email, t: Date.now(), d: DB }))) store.del('cache');
}

""")
sub(core, r"^ *if \(NO_STATE\.indexOf\(a\) < 0\) p = Object\.assign.*\n", "")
sub(core, r" fillPending\(\); \} // the click", " } // the click")
sub(core, r"call\('init', force \? \{ cv: \{\}, cs: \{\} \} : \{\}\)", "call('init', { force: !!force })")
sub(core, r" \|\| \(r\.delta && r\.delta\[k\]\)\)", ")")
sub(core, r"^ *fillPending\(\);\n", "")
sub(core, r" DB\.vers = DB\.vers \|\| \{\};", "")
sub(core, r"Cannot reach the server\. Check API_URL in assets/js/core\.js and the Apps Script deployment\.", "Cannot reach the server. Please try again.")
sub('assets/js/leave.js', r"The email is sent from the Google account that owns the Apps Script\.", "")
sub('pages/roles.html', r"No roles yet\. Run setup in Apps Script, or type role names in the Roles sheet\.", "No roles yet.")
sub(api, r"if \((?:!\(p && p\.force\) && )?DB\.me && DB\.tasks && store\.get\('ver'\) === v\)", "if (!(p && p.force) && DB.me && DB.tasks && store.get('ver') === v)")

# >>> 2. Sign out on the server also
sub(core, r"^function signOut\(\) \{.*$", """function signOut() {
  if (tok) fetch(API_BASE + 'auth/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + tok }, keepalive: true }).catch(() => {}); // >>> end the session on server also
  wipe(); tok = ''; DB = { me: null }; location.href = HOME;
}""")

# >>> 3. New logo, click goes to Dashboard
sub(core, r"^const logo = .*$", r'''let lgN = 0; // >>> every logo needs its own id
const logo = z => { const i = 'lg' + (++lgN), s = z || 38; return '<svg class="lg" width="' + s + '" height="' + s + '" viewBox="0 0 48 48" aria-hidden="true"><defs><linearGradient id="' + i + 'a" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#5b4bff"/><stop offset="1" stop-color="#19c9f2"/></linearGradient><clipPath id="' + i + 'c"><rect width="48" height="48" rx="13"/></clipPath></defs><g clip-path="url(#' + i + 'c)"><rect width="48" height="48" fill="url(#' + i + 'a)"/><rect class="lg-shine" x="-20" y="-12" width="9" height="72" fill="#fff" opacity=".3"/></g><g class="lg-cube"><path d="M24 10l12 6.8-12 6.8-12-6.8z" fill="#fff"/><path d="M12 19l11 6.3v12.9L12 31.9z" fill="#fff" opacity=".74"/><path d="M36 19v12.9l-11 6.3V25.3z" fill="#fff" opacity=".48"/></g></svg>'; };''')
sub(core, r'<div class="brand">\' \+ logo\(38\) \+ \'<div><b>Binary Box</b><small>Engineers</small></div></div>',
    '<a class="brand" href="dashboard.html">\' + logo(44) + \'<div><b>Binary Box</b><small>Engineers</small></div></a>')
files[css] += '''
/* >>> Brand logo */
.brand{text-decoration:none;gap:12px;cursor:pointer}
.brand:hover b{color:#aeb9ff}
.brand .lg{width:44px;height:44px;fill:none;stroke:none}
.lg{flex:none;filter:drop-shadow(0 6px 14px rgba(70,88,255,.45))}
.brand .lg path{fill:#fff;stroke:none}
.lg-cube{animation:lgFloat 3.2s ease-in-out infinite}
.lg-shine{transform:translateX(0) rotate(20deg);animation:lgShine 4s ease-in-out infinite}
@keyframes lgFloat{50%{transform:translateY(-2px)}}
@keyframes lgShine{0%,45%{transform:translateX(0) rotate(20deg)}80%,100%{transform:translateX(90px) rotate(20deg)}}
@media (prefers-reduced-motion:reduce){.lg-cube,.lg-shine{animation:none}}
'''

# >>> 4. Browser security rules on every page
api_url = re.search(r"^const API_BASE = '(https?://[^/']+)", files[api], re.M).group(1)
csp = ("<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'self'; "
       "script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/; "
       "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; "
       "img-src 'self' data: blob:; connect-src 'self' data: blob: " + api_url + "; object-src 'none'; base-uri 'self'; form-action 'self'\">\n"
       "<meta name=\"referrer\" content=\"no-referrer\">")
for p in files:
    if p.endswith('.html'): sub(p, r'<meta charset="utf-8">', '<meta charset="utf-8">\n' + csp)

for p, s in files.items():
    open(p, 'w', encoding='utf-8', newline='').write(s)
print('Done. API allowed:', api_url)