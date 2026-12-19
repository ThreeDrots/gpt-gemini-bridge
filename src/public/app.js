// Mini-app frontend, single HTML served by worker at /public/app.
// Dark gold v19 style. Talks to /public/api with Telegram WebApp initData.
export const RECIPES = [
  { id: "new_year_glamour", title: "Новогодний гламур", prompt: "New Year glamour portrait, elegant evening outfit, golden bokeh, festive lights, photorealistic" },
  { id: "tree_party", title: "Вечеринка у ёлки", prompt: "Joyful New Year party by a decorated Christmas tree, cocktail outfit, warm party lights, photorealistic" },
  { id: "fireplace", title: "Вечер у камина", prompt: "Cozy evening by a fireplace, knitted sweater, candlelight, snow outside window, photorealistic" },
  { id: "after_work", title: "После работы", prompt: "After work look, white shirt rolled sleeves, loosened dark tie, evening premium office, panoramic windows, photorealistic" },
  { id: "ice_hole", title: "Прорубь", prompt: "Chest-deep in icy water in an ice hole, reddened skin, breath vapor, snow, pine trees, realistic" },
  { id: "dark_clown", title: "В стиле мрачного клоуна", prompt: "Theatrical dark clown villain style, green hair, white makeup, wide red smile, rainy neon city, photorealistic" },
  { id: "street_fashion", title: "Уличная мода", prompt: "Street fashion portrait, modern city, stylish outfit, natural light, photorealistic, natural proportions" },
  { id: "business", title: "Деловая уверенность", prompt: "Confident business portrait, smart outfit, modern office, soft window light, photorealistic" },
];

export function appHtml() {
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Фото генератор &Dr</title>
<script src="https://telegram.org/js/telegram-web-app.js"></script>
<style>
:root{--bg:#14100c;--card:#211a13;--gold:#e8c476;--text:#f5ead6;--muted:#b8a888;--accent:#c9a24b}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font-family:system-ui,sans-serif;padding:16px 14px 90px}
h1{font-family:Georgia,serif;font-size:26px;margin:4px 0;color:var(--gold)}
.sub{color:var(--muted);font-size:14px;margin-bottom:12px}
.counters{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0}
.chip{background:var(--card);border:1px solid #3a2f20;border-radius:999px;padding:6px 12px;font-size:13px}
.row{display:flex;gap:10px;overflow-x:auto;padding:6px 0}
.recipe{min-width:128px;background:var(--card);border:1px solid #3a2f20;border-radius:16px;padding:14px;cursor:pointer}
.recipe.sel{border-color:var(--gold)}
button{background:var(--accent);color:#1a1409;border:0;border-radius:14px;padding:13px 16px;font-weight:700;font-size:15px;cursor:pointer}
button.ghost{background:var(--card);color:var(--text);border:1px solid #3a2f20}
textarea,input{width:100%;background:var(--card);color:var(--text);border:1px solid #3a2f20;border-radius:14px;padding:12px;font-size:15px}
.card{background:var(--card);border:1px solid #3a2f20;border-radius:18px;padding:14px;margin:12px 0}
.gallery{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.gallery figure{margin:0;position:relative}.gallery img{width:100%;border-radius:14px;display:block}
.sig{position:absolute;left:0;right:0;bottom:8px;text-align:center;font-size:12px;background:rgba(20,16,12,.55);padding:4px;border-radius:8px}
.muted{color:var(--muted);font-size:13px}.err{color:#ff9c8a}
nav{position:fixed;left:0;right:0;bottom:0;background:#1c1610;display:flex;justify-content:space-around;padding:10px;border-top:1px solid #3a2f20}
nav button{background:none;color:var(--muted);font-weight:600}nav button.on{color:var(--gold)}
</style></head><body>
<h1>Фото генератор &Dr</h1>
<div class="sub">Загрузи фото или опиши образ — получи фото. Все фото в HD-качестве. Бесплатное — с аккуратной подписью &Dr, платное — сразу чистое.</div>
<div class="counters" id="counters"><span class="chip">Загрузка…</span></div>
<div id="status" class="muted"></div>

<section id="tab-home">
<h3>Популярные образы</h3><div class="row" id="recipes"></div>
<div class="card">
<label class="muted">Твоё фото (необязательно)</label>
<input type="file" id="photo" accept="image/jpeg,image/png,image/webp">
<div id="photoName" class="muted"></div>
<label class="muted">Или опиши образ своими словами</label>
<textarea id="prompt" rows="3" placeholder="хочу на пляже красиво"></textarea>
<label class="muted">Чем платим</label>
<select id="resource" style="width:100%;padding:12px;border-radius:14px;background:var(--card);color:var(--text)">
<option value="free_rolling">Бесплатная генерация (с подписью)</option>
<option value="paid">Платная чистая HD</option></select>
<p><button id="generate" style="width:100%">Сгенерировать фото</button></p>
<div id="genStatus" class="muted"></div>
</div>
<div class="card"><h3>Помощник &Dr</h3>
<div class="row"><button class="ghost" data-mode="prompt">Составить запрос</button><button class="ghost" data-mode="chat">Придумать вместе</button><button class="ghost" data-mode="chat">Поболтать</button></div>
<textarea id="asstText" rows="2" placeholder="расскажи, какое фото хочешь"></textarea>
<p><button id="asstSend" class="ghost">Спросить помощника</button></p>
<div id="asstOut" class="muted"></div></div>
</section>

<section id="tab-gallery" hidden><h3>Твои генерации</h3><div class="gallery" id="gallery"></div></section>

<section id="tab-profile" hidden>
<div class="card"><h3>Баланс</h3><div id="balance" class="muted"></div></div>
<div class="card"><h3>Тарифы</h3>
<p>10 Stars — 1 чистое HD-фото</p><p><button data-buy="stars_10">Купить за 10 ⭐</button></p>
<p>100 Stars — 12 чистых HD-фото + 100 сообщений помощника</p><p><button data-buy="stars_100">Купить за 100 ⭐</button></p>
<p class="muted">Купленное не сгорает. Бесплатные генерации и сообщения возвращаются через 24 часа после использования.</p></div>
<div class="card"><h3>Друг → чистое HD бесплатно</h3><p class="muted" id="refText">Друг нажмёт Start — HD-кредит придёт автоматически, обычно сразу.</p>
<p><button id="refShare" class="ghost">Позвать друга</button></p></div>
<p class="muted"><a href="/public/terms" style="color:var(--gold)">Условия</a> · <a href="/public/privacy" style="color:var(--gold)">Приватность</a></p>
<p><button id="deleteAccount" class="ghost">Удалить аккаунт и фото</button></p>
</section>

<nav><button data-tab="home" class="on">Главная</button><button data-tab="gallery">Галерея</button><button data-tab="profile">Профиль</button></nav>
<script>
const tg=window.Telegram&&window.Telegram.WebApp; if(tg){tg.ready();tg.expand();}
const initData=tg?tg.initData:"";
let selectedRecipe=null, photoDataUrl=null, referralCode=null;
const $=id=>document.getElementById(id);
async function api(path,opts={}){const r=await fetch("/public/api"+path,{...opts,headers:{"Content-Type":"application/json","X-Telegram-Init-Data":initData,...(opts.headers||{})}});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error_code||("http_"+r.status));return d;}
function fmtCountdown(ts){if(!ts)return"";let s=Math.max(0,Math.floor((ts-Date.now())/1000));const h=String(Math.floor(s/3600)).padStart(2,"0"),m=String(Math.floor(s%3600/60)).padStart(2,"0"),x=String(s%60).padStart(2,"0");return " · следующая через "+h+":"+m+":"+x;}
function renderBalances(b){if(!b)return;$("counters").innerHTML=
 "<span class=chip>Фото бесплатно: "+b.free_generations.available+" из "+b.free_generations.limit+fmtCountdown(b.free_generations.next_return_at)+"</span>"+
 "<span class=chip>Помощник: "+b.free_assistant_messages.available+" из "+b.free_assistant_messages.limit+"</span>"+
 "<span class=chip>Чистые HD: "+b.photo_credits+"</span>";
 $("balance").textContent="Фото бесплатно: "+b.free_generations.available+"/"+b.free_generations.limit+fmtCountdown(b.free_generations.next_return_at)+" · Помощник бесплатно: "+b.free_assistant_messages.available+"/"+b.free_assistant_messages.limit+" · Куплено фото: "+b.photo_credits+" · HD за друга: "+b.referral_hd_credits+" · Сообщений куплено: "+b.assistant_messages;}
const RECIPES=${JSON.stringify(RECIPES)};
$("recipes").innerHTML=RECIPES.map(r=>'<div class="recipe" data-id="'+r.id+'"><b>'+r.title+'</b></div>').join("");
document.querySelectorAll(".recipe").forEach(el=>el.onclick=()=>{document.querySelectorAll(".recipe").forEach(x=>x.classList.remove("sel"));el.classList.add("sel");selectedRecipe=RECIPES.find(r=>r.id===el.dataset.id);$("prompt").value=selectedRecipe.title;});
$("photo").onchange=e=>{const f=e.target.files[0];if(!f)return;const rd=new FileReader();rd.onload=()=>{photoDataUrl=rd.result;$("photoName").textContent="Фото выбрано: "+f.name;};rd.readAsDataURL(f);};
async function refresh(){try{const s=await api("/session",{method:"POST",body:JSON.stringify({initData})});referralCode=s.user.referral_code;renderBalances(s.balances);await loadGallery();}catch(e){$("status").innerHTML='<span class=err>Открой приложение внутри Telegram-бота.</span>';}}
async function loadGallery(){try{const g=await api("/gallery");$("gallery").innerHTML=g.assets.map(a=>'<figure><img data-photo="'+a.id+'" alt=""><figcaption class="muted">'+(a.kind==="signed_preview"?"С подписью &Dr":"Чистое HD")+'</figcaption>'+(a.kind==="signed_preview"?'<button data-hd="'+a.id+'">Открыть чистое HD</button>':"")+'<button class="ghost" data-del="'+a.id+'">Удалить</button></figure>').join("")||'<p class="muted">Здесь появятся твои фото</p>';
document.querySelectorAll("[data-photo]").forEach(async img=>{try{const r=await fetch("/public/api/photo/"+img.dataset.photo,{headers:{"X-Telegram-Init-Data":initData}});if(r.ok)img.src=URL.createObjectURL(await r.blob());}catch(e){}});
document.querySelectorAll("[data-hd]").forEach(b=>b.onclick=async()=>{try{await api("/assets/"+b.dataset.hd+"/hd-unlock",{method:"POST",body:"{}"});refresh();}catch(e){alert("Не хватило HD-кредита: позови друга или купи пакет.");}});
document.querySelectorAll("[data-del]").forEach(b=>b.onclick=async()=>{if(confirm("Удалить это фото?")){await api("/assets/"+b.dataset.del,{method:"DELETE"});refresh();}});}catch(e){}}
$("generate").onclick=async()=>{const prompt=selectedRecipe?selectedRecipe.prompt:($("prompt").value.trim()||"");if(!prompt){$("genStatus").textContent="Выбери образ или опиши, какое фото хочешь.";return;}
$("generate").disabled=true;$("genStatus").textContent="Создаю твоё фото…";
try{const created=await api("/generations",{method:"POST",headers:{"Idempotency-Key":crypto.randomUUID()},body:JSON.stringify({prompt,recipeId:selectedRecipe?selectedRecipe.id:null,resource:$("resource").value,imageDataUrl:photoDataUrl})});
let job=created.job;const phrases=["Создаю твоё фото…","Подбираю освещение и детали…","Почти готово, осталось немного…"];let i=0;
while(job.status==="queued"||job.status==="running"){$("genStatus").textContent=phrases[Math.min(i++,phrases.length-1)];await new Promise(r=>setTimeout(r,3000));const polled=await api("/generations/"+job.id);job=polled.job;if(polled.balances)renderBalances(polled.balances);}
if(job.status==="ready"){$("genStatus").textContent="Готово! Фото в галерее.";await refresh();}
else if(job.status==="unknown"){$("genStatus").textContent="Результат уточняется, генерация не потерялась и не спишется дважды.";}
else{$("genStatus").textContent="Не получилось, ресурс возвращён. Попробуй другой образ.";await refresh();}
}catch(e){$("genStatus").textContent="Ошибка: "+e.message;}finally{$("generate").disabled=false;}};
let asstMode="chat";document.querySelectorAll("[data-mode]").forEach(b=>b.onclick=()=>asstMode=b.dataset.mode);
$("asstSend").onclick=async()=>{try{const r=await api("/assistant",{method:"POST",headers:{"Idempotency-Key":crypto.randomUUID()},body:JSON.stringify({message:$("asstText").value,mode:asstMode})});$("asstOut").textContent=r.text;renderBalances(r.balances);}catch(e){$("asstOut").textContent=e.message==="assistant_unavailable"?"Помощник временно недоступен, сообщение не списано.":"Ошибка: "+e.message;}};
document.querySelectorAll("[data-buy]").forEach(b=>b.onclick=async()=>{try{const o=await api("/orders",{method:"POST",body:JSON.stringify({packageCode:b.dataset.buy})});if(o.invoice_link&&tg&&tg.openInvoice){tg.openInvoice(o.invoice_link,st=>{if(st==="paid")refresh();});}else alert("Оплата откроется внутри Telegram.");}catch(e){alert("Ошибка: "+e.message);}});
$("refShare").onclick=()=>{const link="https://t.me/PhotoDrotsBot?start="+(referralCode||"");if(tg&&tg.openTelegramLink)tg.openTelegramLink("https://t.me/share/url?url="+encodeURIComponent(link));else prompt("Ссылка для друга",link);};
$("deleteAccount").onclick=async()=>{if(confirm("Удалить аккаунт, фото и баланс? Это нельзя отменить.")){await api("/account",{method:"DELETE"});$("status").textContent="Аккаунт удалён.";}};
document.querySelectorAll("nav button").forEach(b=>b.onclick=()=>{document.querySelectorAll("nav button").forEach(x=>x.classList.remove("on"));b.classList.add("on");["home","gallery","profile"].forEach(t=>$("tab-"+t).hidden=t!==b.dataset.tab);});
refresh();
</script></body></html>`;
}

export function legalHtml(kind) {
  const title = kind === "terms" ? "Условия использования" : "Политика приватности";
  const body = kind === "terms" ? `
<p>«Фото генератор &Dr» создаёт фото по твоему описанию и загруженному фото с помощью внешних ИИ-моделей.</p>
<p>Бесплатно: 2 генерации и 10 сообщений помощника, каждое возвращается через 24 часа после использования. Бесплатное фото — с подписью &Dr. Платное фото — чистое HD без подписи. Любое бесплатное фото можно открыть чистым в HD: то же лицо и та же композиция, просто без подписи.</p>
<p>Тарифы: 10 Stars — 1 чистое HD-фото; 100 Stars — 12 чистых HD-фото и 100 сообщений помощника. Купленное не сгорает. Возврат Stars возможен только при непотраченных ресурсах; при частично потраченных — по решению поддержки.</p>
<p>Запрещено загружать чужие фото без согласия, фото несовершеннолетних для сексуализированных образов и любой незаконный контент. Модерация может отклонить запрос; при отказе ресурс возвращается.</p>
<p>Результат ИИ может отличаться от ожидания. Проверяй фото перед публикацией.</p>` : `
<p>Мы храним: твой Telegram ID, баланс, историю генераций и созданные фото, чтобы работала галерея. Бесплатные фото хранятся 30 дней, платные и HD — 180 дней, затем удаляются.</p>
<p>Загруженное исходное фото передаётся провайдеру генерации (Replicate и модель Seedream/Banana) только для создания результата и по умолчанию не хранится у нас после завершения задания.</p>
<p>Сообщения помощнику обрабатывает Google Gemini. Не отправляй пароли, документы и чужие личные данные.</p>
<p>Ты можешь удалить фото или весь аккаунт в профиле приложения. При удалении аккаунта фото, баланс и история удаляются; записи об оплате Stars могут сохраняться в обезличенном виде для учёта.</p>
<p>Мы не продаём личные данные и не используем твои фото для рекламы без твоего согласия.</p>`;
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} — Фото генератор &Dr</title><style>body{background:#14100c;color:#f5ead6;font-family:system-ui,sans-serif;padding:20px;line-height:1.55}h1{color:#e8c476;font-family:Georgia,serif}a{color:#e8c476}</style></head><body><h1>${title}</h1>${body}<p><a href="/public/app">← В приложение</a></p></body></html>`;
}
