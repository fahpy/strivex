const dialogOpeners=new WeakMap();
document.addEventListener('click',e=>{
  const menu=e.target.closest('[data-menu-toggle]');
  if(menu){
    const nav=document.getElementById(menu.getAttribute('aria-controls'));
    const open=menu.getAttribute('aria-expanded')!=='true';
    menu.setAttribute('aria-expanded',String(open));
    nav?.classList.toggle('is-open',open);
  }
  const o=e.target.closest('[data-open]');
  if(o){
    const dialog=document.getElementById(o.dataset.open);
    if(dialog){
      dialogOpeners.set(dialog,o);
      dialog.showModal();
      dialog.querySelector('h3')?.focus();
    }
  }
  if(e.target.closest('[data-close]'))e.target.closest('dialog').close();
  if(e.target.closest('[data-confirm]')&&!window.confirm('Delete this item?'))e.preventDefault();
  const expanded=document.querySelector('[data-menu-toggle][aria-expanded="true"]');
  const nav=expanded&&document.getElementById(expanded.getAttribute('aria-controls'));
  if(expanded&&!e.target.closest('[data-menu-toggle]')&&!nav?.contains(e.target)){
    expanded.setAttribute('aria-expanded','false');
    nav?.classList.remove('is-open');
  }
});
document.querySelectorAll('dialog').forEach(dialog=>dialog.addEventListener('close',()=>dialogOpeners.get(dialog)?.focus()));
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'){
    const menu=document.querySelector('[data-menu-toggle][aria-expanded="true"]');
    if(menu){
      menu.setAttribute('aria-expanded','false');
      document.getElementById(menu.getAttribute('aria-controls'))?.classList.remove('is-open');
      menu.focus();
    }
  }
});
document.addEventListener('submit',e=>{
  const form=e.target;
  if(!(form instanceof HTMLFormElement)||form.method!=='post')return;
  if(form.dataset.submitting==='true'){
    e.preventDefault();
    return;
  }
  form.dataset.submitting='true';
  form.setAttribute('aria-busy','true');
});
const revealTargets=document.querySelectorAll('.hero, main > h2, main > .grid, .trust-strip, .band');
if(!window.matchMedia('(prefers-reduced-motion: reduce)').matches&&'IntersectionObserver' in window){
  const revealObserver=new IntersectionObserver((entries,observer)=>{
    entries.forEach(entry=>{
      if(entry.isIntersecting){
        entry.target.classList.remove('reveal-pending');
        entry.target.classList.add('is-revealed');
        observer.unobserve(entry.target);
      }
    });
  },{rootMargin:'0px 0px -8% 0px',threshold:.08});
  revealTargets.forEach(el=>{
    if(el.getBoundingClientRect().top>window.innerHeight*.92){
      el.classList.add('reveal-pending');
      revealObserver.observe(el);
    }
  });
  window.setTimeout(()=>{
    document.querySelectorAll('.reveal-pending').forEach(el=>{
      el.classList.remove('reveal-pending');
      el.classList.add('is-revealed');
      revealObserver.unobserve(el);
    });
  },2500);
}
const f=document.getElementById('filters');
if(f){
  const params=new URLSearchParams(location.search);
  ['mode','cat','color','max','minstock'].forEach(key=>{
    if(params.has(key)&&f.elements[key])f.elements[key].value=params.get(key);
  });
  f.elements.stock.checked=params.get('stock')==='1';
  const apply=()=>{
    let shown=0;
    document.querySelectorAll('article.card').forEach(c=>{
      const d=c.dataset;
      const mode=f.elements.mode.value,category=f.elements.cat.value,color=f.elements.color.value;
      const max=f.elements.max.value,minStock=f.elements.minstock.value;
      const ok=(!mode||d[mode]==='1')&&(!category||d.cat===category)
        &&(!color||d.colors.split(',').map(x=>x.trim()).includes(color.toLowerCase()))
        &&(!max||+d.price<=+max)&&(!minStock||+d.stock>=+minStock)
        &&(!f.elements.stock.checked||+d.stock>0);
      c.hidden=!ok;if(ok)shown++;
    });
    document.getElementById('empty').hidden=shown>0;
    const next=new URLSearchParams();
    ['mode','cat','color','max','minstock'].forEach(key=>{
      if(f.elements[key].value)next.set(key,f.elements[key].value);
    });
    if(f.elements.stock.checked)next.set('stock','1');
    const query=next.toString();
    history.replaceState(null,'',`${location.pathname}${query?`?${query}`:''}${location.hash}`);
  };
  f.addEventListener('input',apply);f.addEventListener('change',apply);f.addEventListener('submit',e=>e.preventDefault());apply();
}
const out=document.getElementById('moq');
if(out)['players','pairs','unit'].forEach(id=>document.getElementById(id).addEventListener('input',()=>{
  const v=k=>Math.max(0,+document.getElementById(k).value||0),n=Math.floor(v('players')*v('pairs'));
  const d=n>=1000?30:n>=200?22:n>=50?15:0;
  out.textContent=n<50?`${n} pairs. Add ${50-n} more to reach the 50-pair minimum.`:`${n} pairs, ${d}% off. Estimate: $${(n*v('unit')*(1-d/100)).toFixed(2)}`;
}));
