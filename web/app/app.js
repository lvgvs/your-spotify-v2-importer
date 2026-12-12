// History importer UI (EN/TR). Vanilla JS, no innerHTML with data. No login (D59, LAN-only).
const T={
 en:{appName:'History importer',openV2:'Open your_spotify',loading:'Loading…',footer:'Your files stay on this server. Song details come from Spotify.',
  imports:'Imports',newImport:'New import',noImports:'No imports yet.',open:'Open',
  s1:'Files',s1d:'Upload history',s2:'Check',s2d:'What we found',s3:'Song details',s3d:'Look up on Spotify',s4:'Review',s4d:'Ready to import',s5:'Import',s5d:'Safely into your_spotify',
  userQ:'Import into which your_spotify user?',accountQ:'Which of their Spotify accounts is this history from?',noAccount:'This user has no linked Spotify account in your_spotify yet.',noUsers:'No users found in your_spotify.',
  dropTitle:'Drop your Spotify files here',dropText:'The ZIP from Spotify (my_spotify_data.zip) or the Streaming_History_Audio_*.json files. Click to choose.',
  uploading:'Uploading',continue:'Continue',remove:'Remove',deleteImport:'Delete import',deleteShort:'Delete',deleteConfirm:'Delete this import job? Uploaded files for this job will be removed. Already-cached song details stay saved.',forUser:'For',
  foundTitle:'Here is what we found',plays:'plays',playsImport:'plays to import',dates:'Period',songs:'different songs',short:'short plays skipped (under 30 s)',nonMusic:'podcasts / videos skipped',dups:'duplicate plays removed',
  known:'songs already known',lookup:'songs to look up on Spotify',invalidRows:'rows could not be read',lookupBtn:'Look up song details',nextBtn:'Continue',
  spTitle:'Connect a Spotify app (one time)',spText:'To get album, artist and cover details, the importer needs your own free Spotify developer app. Create one at developer.spotify.com/dashboard (any name, redirect URI http://127.0.0.1:8888/callback, tick “Web API”), then copy its Client ID and Client secret here. The app owner needs Spotify Premium.',
  clientId:'Client ID',clientSecret:'Client secret',save:'Save',spConnected:'Spotify app connected',change:'Change',
  oauthTitle:'Optional Fast Mode (sign in to Spotify)',oauthOptional:'This is optional — the normal lookup works fine without signing in. If you sign in, the importer can pre-fill song and artist details from your own Spotify library, which makes the lookup faster.',oauthConnect:'Sign in with Spotify',oauthOpen:'1. Open Spotify in a new tab and approve:',oauthPasteLabel:'2. After approving, the browser shows “This site can’t be reached”. Copy the full address (http://127.0.0.1:8888/callback?...) and paste it here:',oauthPastePlaceholder:'http://127.0.0.1:8888/callback?code=…',oauthFinish:'3. Finish sign-in',oauthConnectedAs:'Signed in as',oauthDisconnect:'Disconnect',
  libPrefill:'Pre-filled from your Spotify library: {s} songs, {a} artists.',
  waitingQuota:'Spotify daily quota reached. Continuing automatically at',fetching:'Looking up song details on Spotify…',fetchTracks:'Songs',fetchCovers:'Album covers',fetchArtists:'Artist pictures',pause:'Pause',resume:'Resume',paused:'Paused. You can close this page; resume any time.',
  waiting:'Spotify asked us to slow down. Continuing automatically at',blocked:'Lookup stopped:',canLeave:'You can close this page — it keeps running on the server.',
  readyTitle:'Ready to import',albums:'albums',artists:'artists',covers:'albums with cover art',
  skippedTitle:'Skipped: songs Spotify could not provide',skippedText:'These songs are not on Spotify any more (or were local files), so they are left out. Everything else is imported.',song:'Song',artist:'Artist',reason:'Reason',
  startImport:'Start safe import →',
  gateTitle:'Safe import into your_spotify',gate1:'your_spotify version is supported',gate2:'Stop the your_spotify server',gate2t:'Stop only the server container of your_spotify (the database must keep running). On ZimaOS/Docker this is the container named like “…server…”. The your_spotify web page will not work until you start it again.',
  gate3:'Back up the whole your_spotify database',gate4:'Import the plays',gate5:'Start the your_spotify server again',gate6:'Check everything after the restart',
  stoppedBtn:'I stopped it — back up and import',running:'The server is still running. Stop it first, then try again.',checking:'Checking…',
  backingUp:'Backing up',importingNow:'Importing…',restartTitle:'Import done — now start your_spotify again',restartText:'Start the your_spotify server container again, wait until its web page opens, then press the button below. The importer checks that nothing was removed by your_spotify’s startup cleanup.',
  startedBtn:'I started it — check now',notRunning:'your_spotify does not answer yet. Wait a moment and try again.',
  verifiedTitle:'Imported and verified',doneText:'plays were added to your_spotify.',already:'were already there',skippedN:'plays skipped (songs not on Spotify)',
  backupMade:'Backup taken before import',deleteBackup:'Delete backup',deleteBackupQ:'Delete this pre-import database backup to free disk space? Full restore will no longer be available for this import (Undo remains available).',backupDeleted:'Pre-import backup deleted',undo:'Undo this import',undoQ:'Remove every play this import added? Stop the your_spotify server first.',restore:'Restore the backup',restoreQ:'Put the whole your_spotify database back exactly as it was before this import? Stop the your_spotify server first.',
  undone:'Import undone',undoneText:'plays removed.',undoneCacheSafe:'Your cached song details are still saved — starting a new import with the same files will reuse them immediately without re-fetching from Spotify.',restored:'Backup restored',restoredText:'your_spotify is back exactly as before this import. Start its server again.',
  recoverTitle:'Something went wrong',recoverText:'Nothing is lost: a full backup was taken before importing. Stop the your_spotify server, then Undo (removes only this import) or Restore (puts the whole database back).',
  verifyFailed:'The check after restart found a problem',back:'Back to list',
  state:{uploading:'Draft',analyzing:'Checking',analyzed:'Checked',fetching:'Looking up',paused:'Paused',fetch_blocked:'Needs attention',reviewed:'Checked',ready:'Ready',importing:'Importing',imported:'Waiting for restart',verified:'Imported',verify_failed:'Check failed',failed:'Failed',undone:'Undone',restored:'Restored'},
  err:{BAD_FILE_NAME:'Only .json and .zip files with simple names are accepted.',DUPLICATE_FILE:'This file was already added.',TOO_LARGE:'File too large.',UNREADABLE_FILE:'Could not read a file. Is it the Spotify export?',NO_HISTORY:'No Spotify listening history found in these files.',BAD_SPOTIFY_KEYS:'Client ID and secret look wrong.',SPOTIFY_CREDENTIALS_REJECTED:'Spotify rejected this Client ID / secret.',SPOTIFY_NOT_CONFIGURED:'Connect a Spotify app first.',SPOTIFY_ACCESS_DENIED:'Spotify refused access. Check that the app owner has Premium.',SPOTIFY_UNAVAILABLE:'Spotify is not responding. Try again later.',OAUTH_BAD_CALLBACK:'That sign-in link does not look right. Try signing in again.',OAUTH_DENIED:'Sign-in was cancelled or refused. You can continue without it.',OAUTH_INVALID_STATE:'This sign-in is no longer valid. Start again.',OAUTH_BAD_REDIRECT:'The redirect address is not allowed.',OAUTH_UNAVAILABLE:'Sign-in is not available on this server.',SPOTIFY_OAUTH_EXPIRED:'The Spotify sign-in has expired. Sign in again.',PLAN_CHANGED:'Something changed since the check. Review again.',BUSY:'Another import is running.',INTERRUPTED_IMPORT:'The import was interrupted.',UNKNOWN_ACCOUNT:'Choose a Spotify account.',UNKNOWN_USER:'Choose a user.',IMPORT_FAILED:'The import failed.',SERVER_RUNNING:'The your_spotify server is still running. Stop it first.',SERVER_NOT_RUNNING:'your_spotify does not answer yet.',SCHEMA_NEWER:'This your_spotify version is newer than the importer supports.',SCHEMA_OLDER:'This your_spotify version is older than the importer supports.',SCHEMA_UNKNOWN:'Could not recognise this your_spotify database.',DATABASE_CHANGED_DURING_BACKUP:'The database changed during the backup. Is the server really stopped?',BACKUP_FILE_MISMATCH:'The backup could not be verified.',RESTORE_VERIFY_FAILED:'The restore could not be verified.',NO_UNDO:'Nothing to undo.',USER_NOT_FOUND:'The your_spotify user no longer exists.'},
  reasons:{NOT_ON_SPOTIFY:'Not on Spotify',SPOTIFY_DATA_INVALID:'Spotify data incomplete',DETAILS_INCOMPLETE:'Details incomplete',ALBUM_DETAILS_DISAGREE:'Album details disagree',NOT_LOOKED_UP:'Not looked up'}},
 tr:{appName:'Geçmiş aktarıcı',openV2:'your_spotify\'ı aç',loading:'Yükleniyor…',footer:'Dosyalarınız bu sunucuda kalır. Şarkı bilgileri Spotify\'dan gelir.',
  imports:'Aktarımlar',newImport:'Yeni aktarım',noImports:'Henüz aktarım yok.',open:'Aç',
  s1:'Dosyalar',s1d:'Geçmişi yükle',s2:'Kontrol',s2d:'Ne bulduk',s3:'Şarkı bilgileri',s3d:'Spotify\'da ara',s4:'İnceleme',s4d:'Aktarıma hazır',s5:'Aktarım',s5d:'Güvenle your_spotify\'a',
  userQ:'Hangi your_spotify kullanıcısına aktarılsın?',accountQ:'Bu geçmiş kullanıcının hangi Spotify hesabına ait?',noAccount:'Bu kullanıcının your_spotify\'da bağlı Spotify hesabı yok.',noUsers:'your_spotify\'da kullanıcı bulunamadı.',
  dropTitle:'Spotify dosyalarınızı buraya bırakın',dropText:'Spotify\'dan gelen ZIP (my_spotify_data.zip) ya da Streaming_History_Audio_*.json dosyaları. Seçmek için tıklayın.',
  uploading:'Yükleniyor',continue:'Devam',remove:'Kaldır',deleteImport:'Aktarmayı sil',deleteShort:'Sil',deleteConfirm:'Bu aktarma silinsin mi? Bu işe yüklenen dosyalar kaldırılır; önbelleğe alınmış şarkı bilgileri korunur.',forUser:'Kullanıcı',
  foundTitle:'Bulduklarımız',plays:'dinleme',playsImport:'aktarılacak dinleme',dates:'Dönem',songs:'farklı şarkı',short:'kısa dinleme atlandı (30 sn altı)',nonMusic:'podcast / video atlandı',dups:'tekrarlanan dinleme çıkarıldı',
  known:'şarkı zaten biliniyor',lookup:'şarkı Spotify\'da aranacak',invalidRows:'satır okunamadı',lookupBtn:'Şarkı bilgilerini getir',nextBtn:'Devam',
  spTitle:'Bir Spotify uygulaması bağlayın (bir kez)',spText:'Albüm, sanatçı ve kapak bilgileri için kendi ücretsiz Spotify geliştirici uygulamanız gerekir. developer.spotify.com/dashboard adresinde bir tane oluşturun (herhangi bir ad, yönlendirme adresi http://127.0.0.1:8888/callback, “Web API” işaretli), sonra Client ID ve Client secret değerlerini buraya kopyalayın. Uygulama sahibinin Spotify Premium olması gerekir.',
  clientId:'Client ID',clientSecret:'Client secret',save:'Kaydet',spConnected:'Spotify uygulaması bağlı',change:'Değiştir',
  oauthTitle:'İsteğe bağlı hızlı mod (Spotify\'a giriş)',oauthOptional:'Bu isteğe bağlıdır — giriş yapmadan normal arama sorunsuz çalışır. Giriş yaparsanız aktarıcı şarkı ve sanatçı bilgilerini kendi Spotify kitaplığınızdan önceden doldurabilir; bu aramayı hızlandırır.',oauthConnect:'Spotify\'a giriş yap',oauthOpen:'1. Yeni sekmede Spotify\'ı açın ve onaylayın:',oauthPasteLabel:'2. Onayladıktan sonra tarayıcı “Bu siteye ulaşılamaz” gösterir. Adres çubuğundaki tam adresi (http://127.0.0.1:8888/callback?...) kopyalayıp buraya yapıştırın:',oauthPastePlaceholder:'http://127.0.0.1:8888/callback?code=…',oauthFinish:'3. Girişi tamamla',oauthConnectedAs:'Giriş yapıldı',oauthDisconnect:'Bağlantıyı kes',
  libPrefill:'Spotify kitaplığınızdan önceden dolduruldu: {s} şarkı, {a} sanatçı.',
  waitingQuota:'Spotify günlük kota sınırına ulaşıldı. Otomatik devam zamanı',fetching:'Şarkı bilgileri Spotify\'dan alınıyor…',fetchTracks:'Şarkılar',fetchCovers:'Albüm kapakları',fetchArtists:'Sanatçı resimleri',pause:'Duraklat',resume:'Devam et',paused:'Duraklatıldı. Sayfayı kapatabilirsiniz; istediğiniz zaman devam edin.',
  waiting:'Spotify yavaşlamamızı istedi. Otomatik devam saati',blocked:'Arama durdu:',canLeave:'Bu sayfayı kapatabilirsiniz — sunucuda çalışmaya devam eder.',
  readyTitle:'Aktarıma hazır',albums:'albüm',artists:'sanatçı',covers:'kapaklı albüm',
  skippedTitle:'Atlananlar: Spotify\'ın veremediği şarkılar',skippedText:'Bu şarkılar artık Spotify\'da yok (ya da yerel dosyaydı), bu yüzden dışarıda bırakılır. Geri kalan her şey aktarılır.',song:'Şarkı',artist:'Sanatçı',reason:'Neden',
  startImport:'Güvenli aktarımı başlat →',
  gateTitle:'your_spotify\'a güvenli aktarım',gate1:'your_spotify sürümü destekleniyor',gate2:'your_spotify sunucusunu durdurun',gate2t:'your_spotify\'ın yalnızca sunucu (server) kapsayıcısını durdurun (veritabanı çalışmaya devam etmeli). ZimaOS/Docker\'da adı “…server…” gibi olan kapsayıcıdır. Yeniden başlatana kadar your_spotify web sayfası çalışmaz.',
  gate3:'your_spotify veritabanının tamamını yedekle',gate4:'Dinlemeleri aktar',gate5:'your_spotify sunucusunu yeniden başlatın',gate6:'Yeniden başlatmadan sonra her şeyi kontrol et',
  stoppedBtn:'Durdurdum — yedekle ve aktar',running:'Sunucu hâlâ çalışıyor. Önce durdurun, sonra tekrar deneyin.',checking:'Kontrol ediliyor…',
  backingUp:'Yedekleniyor',importingNow:'Aktarılıyor…',restartTitle:'Aktarım bitti — şimdi your_spotify\'ı yeniden başlatın',restartText:'your_spotify sunucu kapsayıcısını yeniden başlatın, web sayfası açılana kadar bekleyin, sonra aşağıdaki düğmeye basın. Aktarıcı, your_spotify\'ın açılış temizliğinin hiçbir şey silmediğini kontrol eder.',
  startedBtn:'Başlattım — şimdi kontrol et',notRunning:'your_spotify henüz yanıt vermiyor. Biraz bekleyip tekrar deneyin.',
  verifiedTitle:'Aktarıldı ve doğrulandı',doneText:'dinleme your_spotify\'a eklendi.',already:'zaten vardı',skippedN:'dinleme atlandı (Spotify\'da olmayan şarkılar)',
  backupMade:'Aktarım öncesi alınan yedek',deleteBackup:'Yedeği sil',deleteBackupQ:'Disk alanı açmak için aktarım öncesi alınan bu veritabanı yedeği silinsin mi? Bu iş için tam yedekten geri yükleme artık yapılamaz (Geri Al seçeneği korunur).',backupDeleted:'Aktarım öncesi yedek silindi',undo:'Bu aktarımı geri al',undoQ:'Bu aktarımın eklediği tüm dinlemeler silinsin mi? Önce your_spotify sunucusunu durdurun.',restore:'Yedeği geri yükle',restoreQ:'your_spotify veritabanının tamamı bu aktarımdan önceki haline döndürülsün mü? Önce your_spotify sunucusunu durdurun.',
  undone:'Aktarım geri alındı',undoneText:'dinleme silindi.',undoneCacheSafe:'Spotify\'dan çekilen şarkı bilgileri önbellekte güvende — aynı dosyalarla yeni bir aktarma başlattığınızda tekrar beklemeden anında kullanılır.',restored:'Yedek geri yüklendi',restoredText:'your_spotify bu aktarımdan önceki haline döndü. Sunucusunu yeniden başlatın.',
  recoverTitle:'Bir sorun oluştu',recoverText:'Hiçbir şey kaybolmadı: aktarımdan önce tam yedek alındı. your_spotify sunucusunu durdurun, sonra Geri Al (yalnızca bu aktarımı kaldırır) ya da Geri Yükle (veritabanının tamamını geri koyar).',
  verifyFailed:'Yeniden başlatma sonrası kontrol bir sorun buldu',back:'Listeye dön',
  state:{uploading:'Taslak',analyzing:'Kontrol ediliyor',analyzed:'Kontrol edildi',fetching:'Aranıyor',paused:'Duraklatıldı',fetch_blocked:'İlgi gerekiyor',reviewed:'Kontrol edildi',ready:'Hazır',importing:'Aktarılıyor',imported:'Yeniden başlatma bekleniyor',verified:'Aktarıldı',verify_failed:'Kontrol başarısız',failed:'Başarısız',undone:'Geri alındı',restored:'Geri yüklendi'},
  err:{BAD_FILE_NAME:'Yalnızca basit adlı .json ve .zip dosyaları kabul edilir.',DUPLICATE_FILE:'Bu dosya zaten eklendi.',TOO_LARGE:'Dosya çok büyük.',UNREADABLE_FILE:'Bir dosya okunamadı. Spotify dışa aktarımı mı?',NO_HISTORY:'Bu dosyalarda Spotify dinleme geçmişi bulunamadı.',BAD_SPOTIFY_KEYS:'Client ID ve secret hatalı görünüyor.',SPOTIFY_CREDENTIALS_REJECTED:'Spotify bu Client ID / secret\'ı reddetti.',SPOTIFY_NOT_CONFIGURED:'Önce bir Spotify uygulaması bağlayın.',SPOTIFY_ACCESS_DENIED:'Spotify erişimi reddetti. Uygulama sahibinin Premium olduğundan emin olun.',SPOTIFY_UNAVAILABLE:'Spotify yanıt vermiyor. Daha sonra deneyin.',OAUTH_BAD_CALLBACK:'Bu giriş bağlantısı doğru görünmüyor. Tekrar giriş yapmayı deneyin.',OAUTH_DENIED:'Giriş iptal edildi ya da reddedildi. Giriş olmadan devam edebilirsiniz.',OAUTH_INVALID_STATE:'Bu giriş artık geçerli değil. Yeniden başlayın.',OAUTH_BAD_REDIRECT:'Bu yönlendirme adresine izin verilmiyor.',OAUTH_UNAVAILABLE:'Bu sunucuda giriş kullanılamıyor.',SPOTIFY_OAUTH_EXPIRED:'Spotify girişinin süresi doldu. Tekrar giriş yapın.',PLAN_CHANGED:'Kontrolden sonra bir şey değişti. Yeniden inceleyin.',BUSY:'Başka bir aktarım çalışıyor.',INTERRUPTED_IMPORT:'Aktarım yarıda kaldı.',UNKNOWN_ACCOUNT:'Bir Spotify hesabı seçin.',UNKNOWN_USER:'Bir kullanıcı seçin.',IMPORT_FAILED:'Aktarım başarısız oldu.',SERVER_RUNNING:'your_spotify sunucusu hâlâ çalışıyor. Önce durdurun.',SERVER_NOT_RUNNING:'your_spotify henüz yanıt vermiyor.',SCHEMA_NEWER:'Bu your_spotify sürümü aktarıcının desteklediğinden yeni.',SCHEMA_OLDER:'Bu your_spotify sürümü aktarıcının desteklediğinden eski.',SCHEMA_UNKNOWN:'Bu your_spotify veritabanı tanınamadı.',DATABASE_CHANGED_DURING_BACKUP:'Yedekleme sırasında veritabanı değişti. Sunucu gerçekten durdu mu?',BACKUP_FILE_MISMATCH:'Yedek doğrulanamadı.',RESTORE_VERIFY_FAILED:'Geri yükleme doğrulanamadı.',NO_UNDO:'Geri alınacak bir şey yok.',USER_NOT_FOUND:'your_spotify kullanıcısı artık yok.'},
  reasons:{NOT_ON_SPOTIFY:'Spotify\'da yok',SPOTIFY_DATA_INVALID:'Spotify verisi eksik',DETAILS_INCOMPLETE:'Bilgiler eksik',ALBUM_DETAILS_DISAGREE:'Albüm bilgileri uyuşmuyor',NOT_LOOKED_UP:'Aranmadı'}}
};
let lang=localStorage.getItem('lang')||(navigator.language?.startsWith('tr')?'tr':'en');
const t=k=>k.split('.').reduce((o,p)=>o?.[p],T[lang])??k.split('.').reduce((o,p)=>o?.[p],T.en)??k;
const $=s=>document.querySelector(s);
function h(tag,attrs={},...kids){const e=document.createElement(tag);for(const[k,v]of Object.entries(attrs||{})){if(v==null||v===false)continue;if(k.startsWith('on'))e.addEventListener(k.slice(2),v);else if(k==='class')e.className=v;else if(k==='style')e.style.cssText=v;else if(k==='checked'||k==='disabled'||k==='value')e[k]=v;else if(v===true)e.setAttribute(k,'');else e.setAttribute(k,v);}for(const c of kids.flat())if(c!=null&&c!==false)e.append(c instanceof Node?c:String(c));return e;}
const nf=n=>new Intl.NumberFormat(lang==='tr'?'tr-TR':'en-US').format(n??0);
const df=d=>d?new Date(d).toLocaleDateString(lang==='tr'?'tr-TR':'en-GB',{year:'numeric',month:'short',day:'numeric'}):'–';
const sz=b=>b>1073741824?(b/1073741824).toFixed(1)+' GB':b>1048576?(b/1048576).toFixed(1)+' MB':Math.ceil(b/1024)+' KB';
async function api(method,path,body,raw){
 const r=await fetch('/api/'+path,{method,headers:{'x-importer':'1',...(raw?{'content-type':'application/octet-stream'}:body?{'content-type':'application/json'}:{})},body:raw??(body?JSON.stringify(body):undefined)});
 const data=await r.json().catch(()=>({}));if(!r.ok){const e=new Error(data.error||'ERROR');e.code=data.error;e.status=r.status;throw e;}return data;
}
const errText=e=>T.en.err[e?.code]?t('err.'+e.code):(e?.code||e?.message||'Error');
let status=null,current=null,poll=null,liveView=null;
const main=()=>$('#main');
function render(...nodes){clearTimeout(poll);liveView=null;main().replaceChildren(...nodes);}
function applyStatic(){document.documentElement.lang=lang;for(const e of document.querySelectorAll('[data-t]'))e.textContent=t(e.dataset.t);$('#lang').textContent=lang==='en'?'TR':'EN';document.title=t('appName')+' · your_spotify';}
$('#lang').onclick=()=>{lang=lang==='en'?'tr':'en';localStorage.setItem('lang',lang);applyStatic();route();};
async function start(){
 applyStatic();status=await api('GET','status').catch(()=>({spotify:{configured:false}}));
 $('#openV2').classList.toggle('hidden',!status.yourSpotifyUrl);if(status.yourSpotifyUrl)$('#openV2').href=status.yourSpotifyUrl;route();
}
function route(){if(current)return showJob(current);return listView();}
const pillClass=s=>s==='verified'?'ok':['failed','fetch_blocked','verify_failed'].includes(s)?'bad':['fetching','importing','analyzing','imported'].includes(s)?'run':'';
const canDelete=j=>!['fetching','importing','imported','verified','verify_failed','analyzing','reviewed'].includes(j.state);
function deleteJobBtn(j,compact=false){
 if(!canDelete(j))return null;
 return h('button',{class:compact?'ghost':'danger',onclick:async e=>{
  if(!confirm(t('deleteConfirm')))return;
  e.target.disabled=true;
  try{await api('DELETE','jobs/'+j.id);if(current===j.id)current=null;route();}
  catch(x){alert(errText(x));e.target.disabled=false;}
 }},compact?t('deleteShort'):t('deleteImport'));
}
async function listView(){
 const jobs=await api('GET','jobs').catch(()=>[]);
 const items=jobs.map(j=>h('li',{},h('div',{},h('div',{},`${j.username??'?'} · `,j.analysis?`${nf(j.analysis.musicPlays)} ${t('plays')}`:(j.files.map(f=>f.name).join(', ')||t('state.uploading'))),h('div',{class:'muted',style:'font-size:13px'},`${df(j.createdAt)} · ${j.account}${j.analysis?` · ${df(j.analysis.dateFrom)} – ${df(j.analysis.dateTo)}`:''}`)),
  h('div',{class:'row'},h('span',{class:'pill '+pillClass(j.state)},t('state.'+j.state)),h('button',{class:'ghost',onclick:()=>{current=j.id;route();}},t('open')),deleteJobBtn(j,true))));
 render(h('div',{class:'card'},h('div',{class:'row spread'},h('h1',{},t('imports')),h('button',{onclick:newJobView},'+ '+t('newImport'))),
  items.length?h('ul',{class:'jobs'},items):h('p',{class:'muted'},t('noImports'))));
 if(!jobs.length)newJobView();
}
function steps(n){const s=[['s1','s1d'],['s2','s2d'],['s3','s3d'],['s4','s4d'],['s5','s5d']];return h('div',{class:'steps'},s.map(([a,b],i)=>h('div',{class:'step'+(i+1===n?' now':i+1<n?' done':'')},h('b',{},`${i+1}. ${t(a)}`),t(b))));}
const backLink=()=>h('div',{style:'margin-bottom:12px'},h('button',{class:'ghost',onclick:()=>{current=null;route();}},'← '+t('back')));
const forLine=j=>h('p',{class:'muted'},`${t('forUser')}: ${j.username??'?'} · ${j.account}`);

async function newJobView(){
 const users=await api('GET','users').catch(()=>[]);const err=h('div',{class:'error'});
 if(!users.length)return render(backLink(),h('div',{class:'card'},h('p',{class:'note err'},t('noUsers'))));
 const userSel=h('select',{id:'user'},users.map(u=>h('option',{value:u.id},u.username??u.id)));
 const acctSel=h('select',{id:'acct'}),acctNote=h('p',{class:'note warn hidden'},t('noAccount'));
 const fill=()=>{const u=users.find(x=>x.id===userSel.value);acctSel.replaceChildren(...u.accounts.map(a=>h('option',{value:a.spotifyId},`${a.displayName||a.spotifyId}${a.displayName?` (${a.spotifyId})`:''}`)));acctNote.classList.toggle('hidden',u.accounts.length>0);acctSel.disabled=!u.accounts.length;};
 userSel.onchange=fill;fill();
 const go=async files=>{err.textContent='';if(acctSel.disabled||!acctSel.value){err.textContent=t('err.UNKNOWN_ACCOUNT');return;}
  try{const job=await api('POST','jobs',{user:userSel.value,account:acctSel.value});current=job.id;await uploadFiles(job.id,files);}catch(e){err.textContent=errText(e);}};
 render(backLink(),steps(1),h('div',{class:'card'},h('label',{for:'user'},t('userQ')),userSel,h('label',{for:'acct'},t('accountQ')),acctSel,acctNote,h('div',{style:'height:14px'}),dropZone(go),err));
}
function dropZone(onFiles){
 const input=h('input',{type:'file',multiple:true,accept:'.json,.zip',class:'hidden',onchange:()=>onFiles([...input.files])});
 const z=h('div',{class:'drop',tabindex:'0',onclick:()=>input.click(),onkeydown:e=>{if(e.key==='Enter')input.click();},
  ondragover:e=>{e.preventDefault();z.classList.add('over');},ondragleave:()=>z.classList.remove('over'),ondrop:e=>{e.preventDefault();z.classList.remove('over');onFiles([...e.dataTransfer.files]);}},
  h('strong',{},t('dropTitle')),h('span',{class:'muted'},t('dropText')),input);
 return z;
}
async function uploadFiles(id,files){
 const st=h('p',{class:'muted'});render(steps(1),h('div',{class:'card'},h('div',{class:'row'},h('span',{class:'spin'}),st)));
 let lastErr=null;
 for(const [i,f] of files.entries()){st.textContent=`${t('uploading')} ${i+1}/${files.length}: ${f.name}`;try{await api('PUT',`jobs/${id}/files/${encodeURIComponent(f.name)}`,null,f);}catch(e){lastErr=`${f.name}: ${errText(e)}`;}}
 await showJob(id,lastErr);
}
async function showJob(id,flash){
 clearTimeout(poll);
 let j;try{j=await api('GET','jobs/'+id);}catch{current=null;return listView();}
 const view=({uploading:uploadView,analyzing:busyView,analyzed:checkView,fetching:fetchView,paused:fetchView,fetch_blocked:fetchView,reviewed:busyView,ready:readyView,importing:importingView,imported:restartView,verified:doneView,verify_failed:recoverView,failed:recoverView,undone:undoneView,restored:restoredView})[j.state]??recoverView;
 view(j,flash);
 if(['analyzing','fetching','reviewed','importing'].includes(j.state))poll=setTimeout(()=>{if(current===id)showJob(id);},1500);
}
const errorNote=(j,flash)=>[flash&&h('p',{class:'note err'},flash),j.error&&h('p',{class:'note err'},errText(j.error)+(j.error.file?` (${j.error.file})`:'')+(j.error.message?`: ${j.error.message}`:''))];
function uploadView(j,flash){
 const err=h('div',{class:'error'});
 render(backLink(),steps(1),h('div',{class:'card'},forLine(j),...errorNote(j,flash),
  h('ul',{class:'files'},j.files.map(f=>h('li',{},h('span',{},`${f.name} · ${sz(f.size)}`),h('button',{class:'ghost',onclick:async()=>{await api('DELETE',`jobs/${j.id}/files/${encodeURIComponent(f.name)}`).catch(()=>{});showJob(j.id);}},t('remove'))))),
  dropZone(files=>uploadFiles(j.id,files)),
  h('div',{class:'row spread',style:'margin-top:16px'},deleteJobBtn(j),
   h('button',{disabled:!j.files.length,onclick:async e=>{e.target.disabled=true;try{await api('POST',`jobs/${j.id}/analyze`);}catch(x){err.textContent=errText(x);}showJob(j.id);}},t('continue')+' →')),err));
}
function busyView(j){
 if(liveView?.type==='busy'&&liveView.id===j.id&&liveView.state===j.state&&liveView.lang===lang)return;
 render(steps(j.state==='analyzing'?2:3),h('div',{class:'card center'},h('div',{class:'row',style:'justify-content:center'},h('span',{class:'spin'}),h('span',{},t('loading')))));
 liveView={type:'busy',id:j.id,state:j.state,lang};
}
function stat(n,l,big){return h('div',{class:'stat'+(big?' big':'')},h('div',{class:'n'},n),h('div',{class:'l'},l));}
function spotifyBox(onSaved){
 if(status.spotify.configured){const box=h('div',{class:'note'},'✓ '+t('spConnected')+' ',h('button',{class:'ghost',style:'margin-left:8px',onclick:()=>box.replaceWith(spotifyForm(onSaved))},t('change')));return box;}
 return spotifyForm(onSaved);
}
function spotifyForm(onSaved){
 const id=h('input',{type:'text',autocomplete:'off',spellcheck:'false',value:status.spotify.clientId||''}),sec=h('input',{type:'password',autocomplete:'off'}),err=h('div',{class:'error'});
 return h('div',{class:'card',style:'background:var(--card2)'},h('h2',{},t('spTitle')),h('p',{class:'muted'},t('spText')),
  h('label',{},t('clientId')),id,h('label',{},t('clientSecret')),sec,
  h('div',{style:'margin-top:14px'},h('button',{onclick:async e=>{e.target.disabled=true;err.textContent='';try{await api('PUT','settings/spotify',{clientId:id.value,clientSecret:sec.value});status=await api('GET','status');onSaved();}catch(x){err.textContent=errText(x);e.target.disabled=false;}}},t('save'))),err);
}
const libNote=f=>t('libPrefill').replaceAll('{s}',nf(f.libraryTracksMatched??0)).replaceAll('{a}',nf(f.libraryArtistsMatched??0));
function oauthBox(onChange){
 const err=h('div',{class:'error'});
 const box=h('div',{class:'card',style:'background:var(--card2)'},h('h2',{},t('oauthTitle')),h('p',{class:'muted'},t('oauthOptional')),err);
 const refresh=async()=>{status=await api('GET','status');onChange();};
 if(status.spotify.oauthConnected){
  box.append(h('p',{class:'note'},'✓ '+t('oauthConnectedAs')+' '+(status.spotify.oauthUser?.displayName??status.spotify.oauthUser?.id??'?')),
   h('button',{class:'ghost',onclick:async e=>{e.target.disabled=true;try{await api('POST','spotify/oauth/disconnect');await refresh();}catch(x){err.textContent=errText(x);e.target.disabled=false;}}},t('oauthDisconnect')));
  return box;
 }
 const form=h('div');
 const startStep=h('div',{},h('button',{onclick:async e=>{e.target.disabled=true;err.textContent='';
  try{const r=await api('POST','spotify/oauth/start');form.replaceChildren(nextSteps(r));}catch(x){err.textContent=errText(x);e.target.disabled=false;}}},t('oauthConnect')));
 const nextSteps=({authorizeUrl,redirectUri})=>h('div',{},
  h('p',{},t('oauthOpen'),' ',h('a',{href:authorizeUrl,target:'_blank',rel:'noopener'},authorizeUrl.slice(0,60)+'… ↗')),
  h('label',{},t('oauthPasteLabel')),h('input',{type:'text',spellcheck:'false',placeholder:t('oauthPastePlaceholder'),autocomplete:'off'}),
  h('button',{onclick:async e=>{e.target.disabled=true;err.textContent='';
   const url=e.target.parentElement.querySelector('input').value.trim();
   try{await api('POST','spotify/oauth/complete',{callbackUrl:url,redirectUri});await refresh();}catch(x){err.textContent=errText(x);e.target.disabled=false;}}},t('oauthFinish')));
 form.append(startStep);
 box.append(form);
 return box;
}
function checkView(j,flash){
 const a=j.analysis,dups=a.duplicates.exact+a.duplicates.sameTimeShorter+a.duplicates.within30s,needSpotify=a.toLookUp>0&&!status.spotify.configured;
 const go=h('button',{disabled:needSpotify,onclick:async e=>{e.target.disabled=true;try{await api('POST',`jobs/${j.id}/lookup`);}catch(x){alert(errText(x));}showJob(j.id);}},(a.toLookUp>0?t('lookupBtn'):t('nextBtn'))+' →');
 render(backLink(),steps(2),h('div',{class:'card'},forLine(j),...errorNote(j,flash),h('h2',{},t('foundTitle')),
  h('div',{class:'stats'},stat(nf(a.musicPlays),t('playsImport'),true),stat(`${df(a.dateFrom)} – ${df(a.dateTo)}`,t('dates')),stat(nf(a.uniqueTracks),t('songs')),stat(nf(a.shortPlays),t('short')),stat(nf(a.nonMusic),t('nonMusic')),stat(nf(dups),t('dups')),a.invalidRows?stat(nf(a.invalidRows),t('invalidRows')):null),
  h('div',{class:'stats'},stat(nf(a.knownTracks),t('known')),stat(nf(a.toLookUp),t('lookup'))),
  a.toLookUp>0?spotifyBox(()=>showJob(j.id)):null,
  a.toLookUp>0&&status.spotify.configured?oauthBox(()=>showJob(j.id)):null,h('div',{class:'row spread',style:'margin-top:12px'},deleteJobBtn(j),go)));
}
function fetchView(j){
 const f=j.fetch??{},pct=(d,tot)=>tot?Math.min(100,Math.round(100*(d??0)/tot)):100;
 const running=j.state==='fetching';
 const tracksTotal=f.tracksTotal??j.analysis?.toLookUp??0;
 const tracksDone=Math.max(f.tracksDone??0,f.phase==='library'?(f.libraryTracksMatched??0):0);
 const waitText=()=>f.waitingUntil&&running?`${f.waitingReason==='QUOTA_EXCEEDED'?t('waitingQuota'):t('waiting')} ${new Date(f.waitingUntil).toLocaleString(lang==='tr'?'tr-TR':'en-GB',{weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})}`:'';
 const showLib=f.phase==='library'||f.libraryTracksMatched>0||f.libraryArtistsMatched>0;
 if(liveView?.type==='fetch'&&liveView.id===j.id&&liveView.state===j.state&&liveView.lang===lang){
  const setBar=(b,d,tot,show)=>{b.wrap.classList.toggle('hidden',!show);b.cnt.textContent=`${nf(d)} / ${nf(tot)}`;b.fill.style.width=`${pct(d,tot)}%`;};
  setBar(liveView.tracks,tracksDone,tracksTotal,true);
  setBar(liveView.covers,f.coversDone??0,f.coversTotal??0,Boolean(f.coversTotal));
  setBar(liveView.artists,f.artistsDone??0,f.artistsTotal??0,Boolean(f.artistsTotal));
  liveView.lib.classList.toggle('hidden',!showLib);if(showLib)liveView.lib.textContent=libNote(f);
  const wt=waitText();liveView.wait.classList.toggle('hidden',!wt);if(wt)liveView.wait.textContent=wt;
  return;
 }
 const mkBar=(label,d,tot,show)=>{const cnt=h('span',{class:'muted'},`${nf(d)} / ${nf(tot)}`),fill=h('i',{style:`width:${pct(d,tot)}%`}),wrap=h('div',{class:show?'':'hidden'},h('div',{class:'row spread'},h('span',{},label),cnt),h('div',{class:'bar'},fill));return {wrap,cnt,fill};};
 const tracks=mkBar(t('fetchTracks'),tracksDone,tracksTotal,true);
 const covers=mkBar(t('fetchCovers'),f.coversDone??0,f.coversTotal??0,Boolean(f.coversTotal));
 const artists=mkBar(t('fetchArtists'),f.artistsDone??0,f.artistsTotal??0,Boolean(f.artistsTotal));
 const lib=h('p',{class:'note'+(showLib?'':' hidden')},showLib?libNote(f):'');
 const wt=waitText(),wait=h('p',{class:'note warn'+(wt?'':' hidden')},wt);
 render(backLink(),steps(3),h('div',{class:'card'},forLine(j),
  h('h2',{},running?h('span',{class:'row'},h('span',{class:'spin'}),t('fetching')):j.state==='paused'?t('paused'):t('blocked')+' '+errText(j.error)),
  tracks.wrap,covers.wrap,artists.wrap,lib,wait,
  j.state==='fetch_blocked'&&['SPOTIFY_NOT_CONFIGURED','SPOTIFY_CREDENTIALS_REJECTED','SPOTIFY_ACCESS_DENIED'].includes(j.error?.code)?spotifyBox(()=>showJob(j.id)):null,
  running?h('p',{class:'muted'},t('canLeave')):null,
  h('div',{class:'row spread'},running?h('span'):deleteJobBtn(j),running?h('button',{class:'ghost',onclick:async()=>{await api('POST',`jobs/${j.id}/pause`);showJob(j.id);}},t('pause')):h('button',{onclick:async()=>{try{await api('POST',`jobs/${j.id}/lookup`);}catch(x){alert(errText(x));}showJob(j.id);}},t('resume')))));
 liveView={type:'fetch',id:j.id,state:j.state,lang,tracks,covers,artists,lib,wait};
}
function skippedList(p){
 if(!p?.skippedTracks)return null;
 return h('div',{},h('h3',{},`${t('skippedTitle')} (${nf(p.skippedTracks)} · ${nf(p.skippedPlays)} ${t('plays')})`),h('p',{class:'muted'},t('skippedText')),
  h('div',{class:'list'},h('table',{},h('tr',{},h('th',{},t('song')),h('th',{},t('artist')),h('th',{},'#'),h('th',{},t('reason'))),p.skipped.map(u=>h('tr',{},h('td',{},u.name??'?'),h('td',{},u.artist??'?'),h('td',{},nf(u.plays)),h('td',{class:'muted'},t('reasons.'+u.reason)))))));
}
function readyView(j,flash){
 const p=j.prepared;
 render(backLink(),steps(4),h('div',{class:'card'},forLine(j),...errorNote(j,flash),h('h2',{},t('readyTitle')),
  h('div',{class:'stats'},stat(nf(p.plays),t('playsImport'),true),stat(nf(p.tracks),t('songs')),stat(nf(p.albums),t('albums')),stat(nf(p.artists),t('artists')),stat(nf(p.albumsWithCover),t('covers'))),
  skippedList(p),h('div',{class:'row spread',style:'margin-top:12px'},deleteJobBtn(j),h('button',{disabled:!p.ready,onclick:()=>gateView(j)},t('startImport')))));
}
const gateRow=(ok,label,extra)=>h('div',{class:'gate'},h('span',{class:'mark '+(ok===true?'ok':ok===false?'bad':'')},ok===true?'✓':ok===false?'✕':'•'),h('div',{},h('b',{},label),extra?h('div',{class:'muted',style:'font-size:14px'},extra):null));
async function gateView(j,msg){
 render(backLink(),steps(5),h('div',{class:'card'},h('div',{class:'row'},h('span',{class:'spin'}),t('checking'))));
 let pf;try{pf=await api('GET',`jobs/${j.id}/preflight`);}catch(e){pf={schema:{ok:false,code:e.code},serverRunning:true};}
 const err=h('div',{class:'error'},msg??'');
 const btn=h('button',{disabled:!pf.schema.ok,onclick:async()=>{btn.disabled=true;err.textContent=t('checking');try{await api('POST',`jobs/${j.id}/start-import`);showJob(j.id);}catch(x){btn.disabled=false;err.textContent=x.code==='SERVER_RUNNING'?t('running'):errText(x);}}},t('stoppedBtn'));
 render(backLink(),steps(5),h('div',{class:'card'},forLine(j),h('h2',{},t('gateTitle')),
  gateRow(pf.schema.ok,t('gate1'),pf.schema.ok?null:errText(pf.schema)),
  gateRow(pf.serverRunning?null:true,t('gate2'),t('gate2t')),
  gateRow(null,t('gate3')),gateRow(null,t('gate4')),gateRow(null,t('gate5')),gateRow(null,t('gate6')),
  h('div',{class:'row',style:'justify-content:flex-end;margin-top:12px'},btn),err));
}
function importingView(j){
 const pr=j.progress;
 render(steps(5),h('div',{class:'card'},forLine(j),h('h2',{},t('gateTitle')),
  gateRow(true,t('gate1')),gateRow(true,t('gate2')),
  gateRow(j.phase==='backup'?null:true,t('gate3'),j.phase==='backup'&&pr?`${t('backingUp')}: ${pr.collection} (${(pr.index??0)+1}/${pr.total??'?'})`:j.backup?sz(j.backup.bytes):null),
  gateRow(null,t('gate4'),j.phase==='import'?t('importingNow'):null),gateRow(null,t('gate5')),gateRow(null,t('gate6')),
  h('div',{class:'row',style:'margin-top:10px'},h('span',{class:'spin'}),h('span',{class:'muted'},t('canLeave')))));
}
function restartView(j,flash){
 const err=h('div',{class:'error'},flash??'');
 const btn=h('button',{onclick:async()=>{btn.disabled=true;err.textContent=t('checking');try{await api('POST',`jobs/${j.id}/verify`);showJob(j.id);}catch(x){btn.disabled=false;err.textContent=x.code==='SERVER_NOT_RUNNING'?t('notRunning'):errText(x);}}},t('startedBtn'));
 render(steps(5),h('div',{class:'card'},forLine(j),h('h2',{},t('restartTitle')),
  gateRow(true,t('gate1')),gateRow(true,t('gate2')),gateRow(true,t('gate3'),j.backup?sz(j.backup.bytes):null),gateRow(true,t('gate4'),`${nf(j.importResult?.newPlays)} ${t('plays')}`),gateRow(null,t('gate5'),t('restartText')),gateRow(null,t('gate6')),
  h('div',{class:'row',style:'justify-content:flex-end;margin-top:12px'},btn),err,recoveryButtons(j)));
}
function recoveryButtons(j){
 return h('details',{},h('summary',{},t('recoverTitle')+'?'),h('p',{class:'muted'},t('recoverText')),
  h('div',{class:'row'},h('button',{class:'danger',onclick:()=>recover(j,'undo','undoQ')},t('undo')),j.backup?h('button',{class:'danger',onclick:()=>recover(j,'restore','restoreQ')},t('restore')):null));
}
async function recover(j,action,q){if(!confirm(t(q)))return;render(h('div',{class:'card center'},h('span',{class:'spin'})));let fl;try{await api('POST',`jobs/${j.id}/${action}`);}catch(x){fl=x.code==='SERVER_RUNNING'?t('running'):errText(x);}showJob(j.id,fl);}
function doneView(j,flash){
 const r=j.importResult;
 const backupRow=j.backup
  ?h('div',{class:'row spread',style:'margin-bottom:8px'},
   h('span',{class:'muted'},`${t('backupMade')}: ${j.backup.id} · ${sz(j.backup.bytes)}`),
   h('button',{class:'ghost',onclick:async e=>{
    if(!confirm(t('deleteBackupQ')))return;
    e.target.disabled=true;
    try{await api('DELETE',`jobs/${j.id}/backup`);showJob(j.id);}
    catch(x){alert(errText(x));e.target.disabled=false;}
   }},t('deleteBackup')))
  :(j.backupDeletedAt?h('p',{class:'muted'},`${t('backupDeleted')} · ${df(j.backupDeletedAt)}`):null);
 render(backLink(),h('div',{class:'card hero'},...errorNote(j,flash),h('div',{class:'big'},nf(r.newPlays)),h('h1',{},t('verifiedTitle')),forLine(j),
  h('p',{},`${nf(r.newPlays)} ${t('doneText')}`+(r.alreadyPresent?` ${nf(r.alreadyPresent)} ${t('already')}.`:'')),
  r.skippedPlays?h('p',{class:'note warn',style:'text-align:left'},`${nf(r.skippedPlays)} ${t('skippedN')}`):null,
  h('div',{class:'row',style:'justify-content:center;margin-top:10px'},status.yourSpotifyUrl?h('a',{class:'btn',href:status.yourSpotifyUrl,target:'_blank',rel:'noopener'},t('openV2')+' ↗'):null)),
  h('div',{class:'card'},skippedList(j.prepared),backupRow,recoveryButtons(j)));
}
function recoverView(j,flash){
 render(backLink(),h('div',{class:'card'},h('h2',{},j.state==='verify_failed'?t('verifyFailed'):t('recoverTitle')),forLine(j),...errorNote(j,flash),
  j.verification?h('pre',{class:'muted',style:'white-space:pre-wrap;font-size:13px'},JSON.stringify(j.verification,null,1)):null,
  j.importResult||j.backup?h('div',{},h('p',{class:'muted'},t('recoverText')),h('div',{class:'row'},j.state==='verify_failed'?h('button',{onclick:async()=>{let fl;try{await api('POST',`jobs/${j.id}/verify`);}catch(x){fl=errText(x);}showJob(j.id,fl);}},t('startedBtn')):null,h('button',{class:'danger',onclick:()=>recover(j,'undo','undoQ')},t('undo')),j.backup?h('button',{class:'danger',onclick:()=>recover(j,'restore','restoreQ')},t('restore')):null)):null,
  canDelete(j)?h('div',{class:'row',style:'margin-top:12px'},deleteJobBtn(j)):null));
}
function undoneView(j,flash){render(backLink(),h('div',{class:'card hero'},...errorNote(j,flash),h('h1',{},t('undone')),h('p',{},`${nf(j.undoResult?.removedPlays)} ${t('undoneText')}`),h('p',{class:'note',style:'text-align:left'},t('undoneCacheSafe')),h('div',{class:'row',style:'justify-content:center;margin-top:12px'},deleteJobBtn(j))));}
function restoredView(j,flash){render(backLink(),h('div',{class:'card hero'},...errorNote(j,flash),h('h1',{},t('restored')),h('p',{},t('restoredText')),h('div',{class:'row',style:'justify-content:center;margin-top:12px'},deleteJobBtn(j))));}
start();
