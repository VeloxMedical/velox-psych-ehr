const box=document.getElementById('users');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
fetch('/auth/dev-users').then(r=>r.json()).then(us=>{
 box.innerHTML=us.map(u=>`<button class="btn" data-id="${esc(u.id)}">${esc(u.name)}, ${esc(u.cred)} · ${esc(u.role)}</button>`).join('')||'<p class="sub">No users. Run npm run seed.</p>';
 box.addEventListener('click',async e=>{const b=e.target.closest('button');if(!b)return;
  const r=await fetch('/auth/dev-login',{method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'velox'},body:JSON.stringify({id:b.dataset.id})});
  if(r.ok)location.href='/'+(location.hash||'');});
});
