(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  let key='', generation=0, busy=false, timer=null, nextAt=0, listStatusPending=true;
  async function call(path,method='GET',body) {
    const r=await fetch('/api/control/v2/devices'+path,{method,cache:'no-store',
      headers:{'X-Device-Admin':key,'Content-Type':'application/json'},
      body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
    if(r.status===429){const h=r.headers.get('Retry-After')||'1';const ms=/^\d+$/.test(h)?Number(h)*1000:Math.max(0,Date.parse(h)-Date.now());nextAt=performance.now()+Math.max(1000,Number.isFinite(ms)?ms:1000);}
    if(!r.ok){const d=await r.json().catch(()=>({}));throw Error(typeof d.detail==='string'?d.detail:'HTTP '+r.status);}
    return r.json();
  }
  function render(devices){
    $('devices').replaceChildren();
    if(!devices.length){const empty=document.createElement('p');empty.textContent='No devices registered yet.';$('devices').append(empty);}
    for(const d of devices){
      const card=document.createElement('section'), title=document.createElement('h2'), info=document.createElement('pre');
      title.textContent=d.name+' — '+(d.online?'Online':'Offline');
      info.textContent=`Device: ${d.device_id}\nSession: ${d.session_id||'None'}\nInvitation: ${d.code||'—'}\nSignaling: ${d.signaling_online?'Connected':'Offline'}\nCamera: ${d.camera_state} | Requested: ${d.desired_camera} | ${d.acknowledged?'Acknowledged':'Pending'}\nInvitation: ${d.locked?'Locked':'Unlocked'}`;
      card.append(title,info);
      const p='/'+encodeURIComponent(d.device_id);
      function button(label,path,method,body,disabled=false,confirmAction=false){
        const b=document.createElement('button');b.textContent=label;b.disabled=disabled;
        b.onclick=async()=>{if(busy||!key||performance.now()<nextAt)return;if(confirmAction&&!confirm(label+'?'))return;busy=true;const g=generation;try{await call(p+path,method,body);if(g===generation)$('status').textContent='Command accepted; wait for device acknowledgement.';}catch(e){if(g===generation)$('status').textContent=e.message;}finally{busy=false;if(g===generation)refresh();}};
        card.append(b);
      }
      button('Create session','/session','POST',undefined,!d.online||!!d.session_id||!d.acknowledged||d.camera_state!=='stopped');
      button('Start camera','/camera','POST',{state:'started'},!d.online||!d.session_id||(d.desired_camera==='stopped'&&(!d.acknowledged||d.camera_state!=='stopped')));
      button('Stop camera','/camera','POST',{state:'stopped'});
      button('End session','/session','DELETE',undefined,!d.session_id,true);
      button('Rotate invitation','/invitation','POST',{action:'rotate_code'},!d.session_id,true);
      button(d.locked?'Unlock':'Lock','/invitation','POST',{action:d.locked?'unlock':'lock'},!d.session_id);
      for(const v of d.viewers)button('Remove '+v.name,'/invitation','POST',{action:'remove',participant_id:v.id},false,true);
      $('devices').append(card);
    }
  }
  async function refresh(){
    if(!key||busy||performance.now()<nextAt)return;
    busy=true;const g=generation;
    try{
      const r=await call('');
      if(g===generation){
        if(!Array.isArray(r.devices))throw Error('Invalid device list response');
        render(r.devices);
        if(listStatusPending){$('status').textContent='Connected. Device list loaded.';listStatusPending=false;}
      }
    }catch(e){if(g===generation){listStatusPending=true;$('devices').replaceChildren();$('status').textContent=e.message;}}
    finally{busy=false;}
  }
  $('connect').onclick=()=>{
    key=$('admin').value;$('admin').value='';generation++;clearInterval(timer);timer=null;
    listStatusPending=true;$('devices').replaceChildren();
    if(!key){$('status').textContent='Enter the device administrator key.';return;}
    $('status').textContent='Connecting...';timer=setInterval(refresh,1500);refresh();
  };
  $('disconnect').onclick=()=>{key='';generation++;clearInterval(timer);timer=null;listStatusPending=true;$('devices').replaceChildren();$('status').textContent='Operator disconnected; device sessions are not ended.';};
})();
