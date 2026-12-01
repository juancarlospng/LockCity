(() => {
  'use strict';
  const app = document.querySelector('#app');
  const logout = document.querySelector('#logout');
  const safe = document.querySelector('#safe-state');
  const toast = document.querySelector('#toast');
  let csrf = '';
  let writesEnabled = false;

  const esc = (value) => String(value ?? '').replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
  const money = (value) => `US$${Number(value || 0).toFixed(2)}`;
  const pct = (value) => `${(Number(value || 0) * 100).toFixed(2)}%`;
  const date = (value) => value ? new Date(value).toLocaleString() : '—';
  const key = (prefix) => `${prefix}-${crypto.randomUUID().replaceAll('-', '')}`;
  const status = (value) => `<span class="status ${esc(value)}">${esc(value)}</span>`;
  const notice = (message, isError=false) => { toast.textContent = message; toast.className = 'show'; if(isError) toast.style.background='#ff8b8b'; setTimeout(() => {toast.className='';toast.style.background='';}, 4000); };

  async function api(path, options={}) {
    const headers = {'Accept':'application/json', ...(options.headers || {})};
    if (options.body) headers['Content-Type'] = 'application/json';
    if (!['GET','HEAD'].includes(options.method || 'GET')) headers['X-CSRF-Token'] = csrf;
    const response = await fetch(`/api/operator/v1${path}`, {...options, headers, credentials:'same-origin'});
    const body = await response.json().catch(() => ({error:'INVALID_RESPONSE'}));
    if (!response.ok) throw new Error(body.error || `HTTP_${response.status}`);
    return body;
  }

  async function authApi(path, options={}) {
    const headers = {'Accept':'application/json', ...(options.headers || {})};
    if (options.body) headers['Content-Type'] = 'application/json';
    if (path === '/logout') headers['X-CSRF-Token'] = csrf;
    const response = await fetch(`/api/auth${path}`, {...options, headers, credentials:'same-origin'});
    const body = await response.json().catch(() => ({error:'INVALID_RESPONSE'}));
    if (!response.ok) throw new Error(body.error || `HTTP_${response.status}`);
    return body;
  }

  async function requireSession() {
    try {
      const me = await authApi('/me');
      csrf = me.csrf_token;
      logout.hidden = false;
      return true;
    } catch (_) {
      if (location.pathname !== '/operator/login') location.assign('/operator/login');
      return false;
    }
  }

  async function loadSafeState() {
    try {
      const state = await api('/status');
      writesEnabled = Boolean(state.affiliate_writes_enabled);
      safe.hidden = false;
      safe.textContent = writesEnabled
        ? 'STAGING WRITE WINDOW OPEN — every action is audited and requires confirmation.'
        : 'SAFE STATE — affiliate writes are disabled. Read-only browsing remains available.';
    } catch (_) {
      writesEnabled = false;
      safe.hidden = false;
      safe.textContent = 'Safe-state unavailable. All write controls are disabled.';
    }
  }

  function tabs(id, active='overview') {
    const base = `/operator/affiliates/${id}`;
    return `<nav class="tabs">
      <a class="${active==='overview'?'active':''}" href="${base}">Overview</a>
      <a class="${active==='commissions'?'active':''}" href="${base}/commissions">Commissions</a>
      <a class="${active==='withdrawals'?'active':''}" href="${base}/withdrawals">Withdrawals</a>
    </nav>`;
  }

  async function renderLogin() {
    logout.hidden = true; safe.hidden = true;
    app.innerHTML = `<section class="panel login"><div class="eyebrow">Secure operator access</div><h1>Sign in</h1>
      <form id="login-form" class="grid">
        <div class="field"><label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username" required></div>
        <div class="field"><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required></div>
        <button type="submit">Continue</button><p id="login-error" class="error"></p>
      </form></section>`;
    document.querySelector('#login-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      try {
        const session = await authApi('/login', {method:'POST', body:JSON.stringify({email:form.get('email'),password:form.get('password')})});
        csrf = session.csrf_token; location.assign('/operator/affiliates');
      } catch (error) { document.querySelector('#login-error').textContent = `Sign-in failed: ${error.message}`; }
    });
  }

  async function renderList() {
    const params = new URLSearchParams(location.search);
    const query = params.toString() ? `?${params}` : '';
    const data = await api(`/affiliates${query}`);
    app.innerHTML = `<div class="page-head"><div><div class="eyebrow">Affiliate administration</div><h1>Affiliates</h1></div>
      <a class="button" href="/operator/affiliates/new">New affiliate</a></div>
      <form class="filters" id="filters">
        <input name="search" value="${esc(params.get('search')||'')}" placeholder="Search name, slug or code" aria-label="Search">
        <select name="status" aria-label="Status"><option value="">All statuses</option>${['pending','active','suspended','closed'].map(v=>`<option ${params.get('status')===v?'selected':''}>${v}</option>`).join('')}</select>
        <input name="coupon_code" value="${esc(params.get('coupon_code')||'')}" placeholder="Coupon code" aria-label="Coupon code">
        <button type="submit" class="ghost">Filter</button>
      </form>
      <div class="table-wrap"><table><thead><tr><th>Name</th><th>Status</th><th>Referral slug</th><th>Coupon fallback</th><th>Rate</th><th>Pending</th><th>Available</th><th>Reserved</th><th>Paid</th><th>Created</th></tr></thead>
      <tbody>${data.items.map(row=>`<tr><td><a href="/operator/affiliates/${esc(row.affiliate_id)}"><strong>${esc(row.display_name)}</strong><br><span class="muted">${esc(row.affiliate_id)}</span></a></td><td>${status(row.status)}</td><td>${row.referral_slug?`/r/${esc(row.referral_slug)}`:'—'}</td><td>${esc(row.coupon_code)||'—'}</td><td>${pct(row.commission_rate)}</td><td>${money(row.pending)}</td><td>${money(row.available)}</td><td>${money(row.reserved)}</td><td>${money(row.paid)}</td><td>${date(row.created_at)}</td></tr>`).join('') || `<tr><td colspan="10" class="empty">No affiliates found.</td></tr>`}</tbody></table></div>`;
    document.querySelector('#filters').addEventListener('submit', (event) => {
      event.preventDefault(); const form = new FormData(event.currentTarget); const next = new URLSearchParams();
      for (const [name,value] of form) if (String(value).trim()) next.set(name,String(value).trim());
      location.assign(`/operator/affiliates?${next}`);
    });
  }

  async function renderApplications() {
    const params = new URLSearchParams(location.search);
    const query = params.toString() ? `?${params}` : '';
    const data = await api(`/affiliate-applications${query}`);
    app.innerHTML = `<div class="page-head"><div><div class="eyebrow">Affiliate intake</div><h1>Applications</h1></div></div>
      <form class="filters" id="application-filters">
        <input name="search" value="${esc(params.get('search')||'')}" placeholder="Search name or email" aria-label="Search applications">
        <select name="status" aria-label="Application status"><option value="">All statuses</option>${['pending','under_review','approved','rejected'].map(v=>`<option value="${v}" ${params.get('status')===v?'selected':''}>${v.replace('_',' ')}</option>`).join('')}</select>
        <button type="submit" class="ghost">Filter</button>
      </form>
      <div class="table-wrap"><table><thead><tr><th>Applicant</th><th>Country</th><th>Status</th><th>Submitted</th><th>Reviewed</th></tr></thead>
      <tbody>${data.items.map(row=>`<tr><td><a href="/operator/applications/${esc(row.application_id)}"><strong>${esc(row.full_name)}</strong><br><span class="muted">${esc(row.email)}</span></a></td><td>${esc(row.country)}</td><td>${status(row.status)}</td><td>${date(row.created_at)}</td><td>${date(row.reviewed_at)}</td></tr>`).join('') || `<tr><td colspan="5" class="empty">No applications found.</td></tr>`}</tbody></table></div>`;
    document.querySelector('#application-filters').addEventListener('submit', event => {
      event.preventDefault(); const form=new FormData(event.currentTarget); const next=new URLSearchParams();
      for(const [name,value] of form) if(String(value).trim()) next.set(name,String(value).trim());
      location.assign(`/operator/applications?${next}`);
    });
  }

  async function renderApplication(id) {
    const [item,audit] = await Promise.all([api(`/affiliate-applications/${id}`),api(`/affiliate-applications/${id}/audit?per_page=20`)]);
    const channels = [['Instagram',item.instagram_url],['TikTok',item.tiktok_url],['Website',item.website_url]].filter(([,value])=>value);
    app.innerHTML = `<div class="page-head"><div><div class="eyebrow">Affiliate application</div><h1>${esc(item.full_name)}</h1></div>${status(item.status)}</div>
      <section class="split"><div class="panel"><h2>Application</h2>
        <dl class="details"><dt>Email</dt><dd>${esc(item.email)}</dd><dt>Country</dt><dd>${esc(item.country)}</dd><dt>Audience</dt><dd>${item.audience_size==null?'Not provided':Number(item.audience_size).toLocaleString()}</dd><dt>Submitted</dt><dd>${date(item.created_at)}</dd></dl>
        <h3>Channels</h3><ul>${channels.map(([label,value])=>`<li><a href="${esc(value)}" target="_blank" rel="noreferrer">${esc(label)}</a></li>`).join('')}</ul>
        <h3>About</h3><p class="prewrap">${esc(item.about)||'Not provided'}</p><h3>Motivation</h3><p class="prewrap">${esc(item.motivation)}</p>
      </div><div class="panel"><h2>Review</h2>
        <form id="application-review" class="grid"><div class="field"><label>Internal notes</label><textarea name="internal_notes" maxlength="4000">${esc(item.internal_notes)}</textarea></div><div class="field"><label>Status</label><select name="status"><option value="">Keep current status</option><option value="under_review">Under review</option><option value="rejected">Rejected</option></select></div><div class="field"><label>Reason</label><input name="reason" minlength="3" maxlength="500" required></div><button ${writesEnabled?'':'disabled'}>Save review</button></form>
        ${item.status==='approved'?`<p>Affiliate created: <a href="/operator/affiliates/${esc(item.affiliate_id)}">${esc(item.affiliate_id)}</a></p>`:`<hr><h2>Approve and activate V03</h2><form id="application-approve" class="grid"><div class="field"><label>Display name</label><input name="display_name" value="${esc(item.full_name)}" required maxlength="200"></div><div class="field"><label>Referral slug</label><input name="referral_slug" required pattern="[a-z0-9]+(?:-[a-z0-9]+)*" maxlength="80"></div><div class="field"><label>Coupon fallback (optional)</label><input name="coupon_code" pattern="[A-Za-z0-9_-]{2,100}"></div><div class="field"><label>Commission rate (%)</label><input name="commission_rate" type="number" min="0" max="100" step="0.01" value="5.00" required></div><div class="field"><label>Reason</label><input name="reason" minlength="3" maxlength="500" required></div><button ${writesEnabled?'':'disabled'}>Approve and create affiliate</button></form>`}
      </div></section><section class="panel audit"><h2>Audit trail</h2>${audit.items.length?audit.items.map(row=>`<pre>${esc(row.action)} · ${esc(row.state)} · ${date(row.created_at)} · ${esc(row.actor_id)}</pre>`).join(''):'<p>No audit events.</p>'}</section>`;
    document.querySelector('#application-review').addEventListener('submit', async event => {
      event.preventDefault(); const form=new FormData(event.currentTarget); const nextStatus=String(form.get('status')||'')||undefined;
      if(nextStatus==='rejected'&&!confirm('Reject this application? This action is audited.')) return;
      const payload={internal_notes:String(form.get('internal_notes')||''),reason:form.get('reason'),idempotency_key:key('application-review')}; if(nextStatus) payload.status=nextStatus;
      try{await api(`/affiliate-applications/${id}`,{method:'PATCH',body:JSON.stringify(payload)});notice('Application review saved.');await renderApplication(id);}catch(error){notice(`Review failed: ${error.message}`,true);}
    });
    const approve=document.querySelector('#application-approve'); if(approve) approve.addEventListener('submit',async event=>{
      event.preventDefault();const form=new FormData(event.currentTarget);if(!confirm('Approve this application and create an active V03 affiliate?'))return;
      const rate=Number(form.get('commission_rate'))/100;const coupon=String(form.get('coupon_code')||'').trim()||null;
      try{const result=await api(`/affiliate-applications/${id}/approve`,{method:'POST',body:JSON.stringify({display_name:form.get('display_name'),referral_slug:form.get('referral_slug'),coupon_code:coupon,commission_rate:String(rate),reason:form.get('reason'),idempotency_key:key('application-approve')})});notice('Application approved and affiliate created.');location.assign(`/operator/affiliates/${result.affiliate.affiliate_id}`);}catch(error){notice(`Approval blocked: ${error.message}`,true);}
    });
  }

  async function renderNew() {
    app.innerHTML = `<div class="page-head"><div><div class="eyebrow">Affiliate administration</div><h1>New affiliate</h1></div></div>
      <section class="panel"><p>Add a unique referral slug, an existing zero-discount Woo coupon fallback, or both. No coupon is created here.</p>
      <form id="affiliate-form" class="grid two">
        <div class="field"><label>Display name</label><input name="display_name" maxlength="200" required></div>
        <div class="field"><label>Referral slug</label><input name="referral_slug" pattern="[a-z0-9]+(?:-[a-z0-9]+)*" maxlength="80"></div>
        <div class="field"><label>Existing Woo coupon (optional fallback)</label><input name="coupon_code" pattern="[A-Za-z0-9_-]{2,100}"></div>
        <div class="field"><label>Commission rate (%)</label><input name="commission_rate" type="number" min="0" max="100" step="0.01" value="5" required></div>
        <div class="field"><label>Status</label><select name="status"><option value="pending">pending</option><option value="active">active</option></select></div>
        <div class="field"><label>Audit reason</label><input name="reason" minlength="3" maxlength="500" required></div>
        <div class="actions"><button type="submit" ${writesEnabled?'':'disabled'}>Create affiliate</button><a class="button ghost" href="/operator/affiliates">Cancel</a></div>
      </form></section>`;
    document.querySelector('#affiliate-form').addEventListener('submit', async (event) => {
      event.preventDefault(); const form = new FormData(event.currentTarget);
      const rate = Number(form.get('commission_rate')) / 100;
      if (!confirm(`Create this affiliate at ${(rate*100).toFixed(2)}% commission?`)) return;
      try {
        const coupon=String(form.get('coupon_code')||'').trim()||null; const slug=String(form.get('referral_slug')||'').trim()||null;
        const result = await api('/affiliates',{method:'POST',body:JSON.stringify({display_name:form.get('display_name'),coupon_code:coupon,referral_slug:slug,commission_rate:String(rate),status:form.get('status'),reason:form.get('reason'),idempotency_key:key('affiliate-create')})});
        location.assign(`/operator/affiliates/${result.affiliate.affiliate_id}`);
      } catch(error){ notice(`Create failed: ${error.message}`,true); }
    });
  }

  async function loadAffiliate(id) {
    const [affiliate, summary] = await Promise.all([api(`/affiliates/${id}`), api(`/affiliates/${id}/summary`)]);
    return {affiliate, summary};
  }

  async function renderDetail(id) {
    const [{affiliate,summary}, audit] = await Promise.all([loadAffiliate(id), api(`/affiliates/${id}/audit?per_page=20`)]);
    app.innerHTML = `<div class="page-head"><div><div class="eyebrow">Affiliate detail</div><h1>${esc(affiliate.display_name)}</h1></div>${status(affiliate.status)}</div>${tabs(id)}
      <section class="grid four"><div class="metric"><span>Pending</span><strong>${money(summary.pending)}</strong></div><div class="metric"><span>Available</span><strong>${money(summary.available)}</strong></div><div class="metric"><span>Reserved</span><strong>${money(summary.reserved)}</strong></div><div class="metric"><span>Paid</span><strong>${money(summary.paid)}</strong></div></section>
      <section class="grid two"><div class="panel"><h2>Settings</h2><form id="update-form" class="grid">
        <div class="field"><label>Display name</label><input name="display_name" value="${esc(affiliate.display_name)}" required></div>
        <div class="field"><label>Referral slug</label><input name="referral_slug" value="${esc(affiliate.referral_slug)}" pattern="[a-z0-9]+(?:-[a-z0-9]+)*" maxlength="80"></div>
        <div class="field"><label>Coupon fallback</label><input name="coupon_code" value="${esc(affiliate.coupon_code)}" pattern="[A-Za-z0-9_-]{2,100}"></div>
        <div class="field"><label>Commission rate (%)</label><input name="commission_rate" type="number" min="0" max="100" step="0.01" value="${(Number(affiliate.commission_rate)*100).toFixed(2)}" required></div>
        <div class="field"><label>Status</label><select name="status">${['pending','active','suspended','closed'].map(v=>`<option ${affiliate.status===v?'selected':''}>${v}</option>`).join('')}</select></div>
        <div class="field"><label>Audit reason</label><input name="reason" minlength="3" maxlength="500" required></div>
        <button type="submit" ${writesEnabled?'':'disabled'}>Save changes</button></form></div>
        <div class="panel"><h2>Attribution</h2><p><strong>${affiliate.referral_slug?`/r/${esc(affiliate.referral_slug)}`:'No referral link'}</strong><br>Signed first-party referral attribution.</p><p>Coupon fallback: ${esc(affiliate.coupon_code)||'none'}</p><p>Rate: ${pct(affiliate.commission_rate)}</p><p>${summary.total_orders_attributed} attributed orders · ${summary.total_commissions} commissions</p><p>Created ${date(affiliate.created_at)}</p></div></section>
      <section class="panel audit"><h2>Audit trail</h2>${audit.items.map(item=>`<p><strong>${esc(item.action)}</strong> ${status(item.state)}<br><span class="muted">${date(item.created_at)} · ${esc(item.actor_id)} · ${esc(item.reason)}</span></p>`).join('') || '<p>No relevant audit events yet.</p>'}</section>`;
    document.querySelector('#update-form').addEventListener('submit', async (event) => {
      event.preventDefault(); const form=new FormData(event.currentTarget); const nextRate=Number(form.get('commission_rate'))/100;
      const sensitive = nextRate !== Number(affiliate.commission_rate);
      if (sensitive && !confirm(`Confirm commission-rate change to ${(nextRate*100).toFixed(2)}%. This affects future sales only.`)) return;
      try { const coupon=String(form.get('coupon_code')||'').trim()||null; const slug=String(form.get('referral_slug')||'').trim()||null; await api(`/affiliates/${id}`,{method:'PATCH',body:JSON.stringify({display_name:form.get('display_name'),coupon_code:coupon,referral_slug:slug,commission_rate:String(nextRate),status:form.get('status'),reason:form.get('reason'),idempotency_key:key('affiliate-update')})}); notice('Affiliate updated.'); await renderDetail(id); }
      catch(error){notice(`Update failed: ${error.message}`,true);}
    });
  }

  async function renderCommissions(id) {
    const params=new URLSearchParams(location.search); const filter=params.get('status');
    const [{affiliate,summary},data]=await Promise.all([loadAffiliate(id),api(`/affiliates/${id}/commissions?per_page=100${filter?`&status=${encodeURIComponent(filter)}`:''}`)]);
    app.innerHTML=`<div class="page-head"><div><div class="eyebrow">Commissions</div><h1>${esc(affiliate.display_name)}</h1></div></div>${tabs(id,'commissions')}
      <form id="commission-filter" class="filters"><select name="status"><option value="">All statuses</option>${['pending','available','reversed','reserved','paid'].map(v=>`<option ${filter===v?'selected':''}>${v}</option>`).join('')}</select><button class="ghost">Filter</button></form>
      <div class="table-wrap"><table><thead><tr><th>Order / line</th><th>Product</th><th>Eligible</th><th>Rate snapshot</th><th>Commission</th><th>Status</th><th>Created</th><th>Actions</th></tr></thead><tbody>${data.items.map(row=>`<tr><td>#${row.order_id}<br><span class="muted">line ${row.order_line_id}</span></td><td>${esc(row.product_name||`Product #${row.product_id}`)}<br><span class="muted">ID ${row.product_id}</span></td><td>${money(row.eligible_net_amount)}</td><td>${pct(row.commission_rate_snapshot)}</td><td>${money(row.commission_amount)}</td><td>${status(row.status)}</td><td>${date(row.created_at)}</td><td><div class="actions">${row.status==='pending'?`<button data-action="approve" data-id="${row.commission_id}" ${writesEnabled?'':'disabled'}>Approve</button>`:''}${['pending','available'].includes(row.status)?`<button class="danger" data-action="reverse" data-id="${row.commission_id}" ${writesEnabled?'':'disabled'}>Reverse</button>`:''}</div></td></tr>`).join('')||'<tr><td colspan="8" class="empty">No commissions.</td></tr>'}</tbody></table></div><p>Balances: ${money(summary.pending)} pending · ${money(summary.available)} available · ${money(summary.reserved)} reserved · ${money(summary.paid)} paid.</p>`;
    document.querySelector('#commission-filter').addEventListener('submit',e=>{e.preventDefault();const v=new FormData(e.currentTarget).get('status');location.assign(`/operator/affiliates/${id}/commissions${v?`?status=${v}`:''}`);});
    document.querySelectorAll('[data-action]').forEach(button=>button.addEventListener('click',async()=>{
      const action=button.dataset.action; const reason=prompt(`Reason to ${action} this commission:`); if(!reason||reason.trim().length<3)return;
      if(action==='reverse'&&!confirm('Reverse this commission? This is a sensitive ledger action.'))return;
      try{await api(`/commissions/${button.dataset.id}/${action}`,{method:'POST',body:JSON.stringify({reason:reason.trim(),idempotency_key:key(`commission-${action}`)})});notice(`Commission ${action}d.`);await renderCommissions(id);}catch(error){notice(`${action} failed: ${error.message}`,true);}
    }));
  }

  async function renderWithdrawals(id) {
    const [{affiliate,summary},data]=await Promise.all([loadAffiliate(id),api(`/affiliates/${id}/withdrawals?per_page=100`)]);
    app.innerHTML=`<div class="page-head"><div><div class="eyebrow">Withdrawals</div><h1>${esc(affiliate.display_name)}</h1></div></div>${tabs(id,'withdrawals')}
      <section class="grid four"><div class="metric"><span>Available</span><strong>${money(summary.available)}</strong></div><div class="metric"><span>Reserved</span><strong>${money(summary.reserved)}</strong></div><div class="metric"><span>Paid</span><strong>${money(summary.paid)}</strong></div><div class="metric"><span>Automatic payouts</span><strong>OFF</strong></div></section>
      <section class="panel"><h2>Record withdrawal request</h2><form id="withdrawal-form" class="filters"><input name="amount" type="number" min="0.01" step="0.01" max="${esc(summary.available)}" placeholder="Amount USD" required><input name="reason" minlength="3" maxlength="500" placeholder="Audit reason" required><button ${writesEnabled?'':'disabled'}>Reserve balance</button></form><p>This reserves ledger balance only. It never sends money.</p></section>
      <div class="table-wrap"><table><thead><tr><th>ID</th><th>Amount</th><th>Status</th><th>Requested</th><th>Approved</th><th>Paid</th><th>Reference</th><th>Actions</th></tr></thead><tbody>${data.items.map(row=>`<tr><td>${esc(row.withdrawal_id)}</td><td>${money(row.amount)}</td><td>${status(row.status)}</td><td>${date(row.requested_at)}</td><td>${date(row.approved_at)}</td><td>${date(row.paid_at)}</td><td>${esc(row.payment_reference||'—')}</td><td><div class="actions">${row.status==='requested'?`<button data-withdrawal="approve" data-id="${row.withdrawal_id}" ${writesEnabled?'':'disabled'}>Approve</button>`:''}${row.status==='approved'?`<button data-withdrawal="paid" data-id="${row.withdrawal_id}" ${writesEnabled?'':'disabled'}>Mark paid</button>`:''}${['requested','approved'].includes(row.status)?`<button class="danger" data-withdrawal="cancel" data-id="${row.withdrawal_id}" ${writesEnabled?'':'disabled'}>Cancel</button>`:''}</div></td></tr>`).join('')||'<tr><td colspan="8" class="empty">No withdrawals.</td></tr>'}</tbody></table></div>`;
    document.querySelector('#withdrawal-form').addEventListener('submit',async e=>{e.preventDefault();const f=new FormData(e.currentTarget);if(!confirm(`Reserve ${money(f.get('amount'))} for a manual withdrawal? No payout will be executed.`))return;try{await api(`/affiliates/${id}/withdrawals`,{method:'POST',body:JSON.stringify({amount:f.get('amount'),reason:f.get('reason'),idempotency_key:key('withdrawal-create')})});notice('Withdrawal requested; balance reserved.');await renderWithdrawals(id);}catch(error){notice(`Withdrawal failed: ${error.message}`,true);}});
    document.querySelectorAll('[data-withdrawal]').forEach(button=>button.addEventListener('click',async()=>{
      const action=button.dataset.withdrawal; const label=action==='paid'?'mark paid':action==='cancel'?'cancel':'approve'; const reason=prompt(`Audit reason to ${label}:`);if(!reason||reason.trim().length<3)return;
      let reference=null;if(action==='paid'){reference=prompt('External/manual payment reference (no bank or PayPal credentials):');if(!reference||reference.trim().length<2)return;}
      const warning=action==='paid'?'Confirm that an external payment already occurred. This does NOT send money.':action==='cancel'?'Cancel this withdrawal and release its reserved balance? No money will move.':'Approve this withdrawal? Approval does not move money.';if(!confirm(warning))return;
      const payload={reason:reason.trim(),idempotency_key:key(`withdrawal-${action}`)};if(action==='paid')payload.reference=reference.trim();
      try{await api(`/withdrawals/${button.dataset.id}/${action}`,{method:'POST',body:JSON.stringify(payload)});notice(action==='paid'?'Withdrawal marked paid.':action==='cancel'?'Withdrawal cancelled; reserved balance released.':'Withdrawal approved.');await renderWithdrawals(id);}catch(error){notice(`Transition failed: ${error.message}`,true);}
    }));
  }

  async function route() {
    if (location.pathname === '/operator/login') return renderLogin();
    if (!await requireSession()) return;
    await loadSafeState();
    const parts=location.pathname.split('/').filter(Boolean);
    try {
      if (parts[1]==='applications'&&parts.length===2) return renderApplications();
      if (parts[1]==='applications'&&parts.length===3) return renderApplication(parts[2]);
      if (parts.length===2) return renderList();
      if (parts.length===3&&parts[2]==='new') return renderNew();
      const id=parts[2];
      if (parts.length===3) return renderDetail(id);
      if (parts[3]==='commissions') return renderCommissions(id);
      if (parts[3]==='withdrawals') return renderWithdrawals(id);
      throw new Error('PAGE_NOT_FOUND');
    } catch(error) { app.innerHTML=`<section class="panel"><h1>Unable to load</h1><p class="error">${esc(error.message)}</p><a href="/operator/affiliates">Back to affiliates</a></section>`; }
  }

  logout.addEventListener('click',async()=>{try{await authApi('/logout',{method:'POST'});}finally{csrf='';location.assign('/operator/login');}});
  route();
})();
