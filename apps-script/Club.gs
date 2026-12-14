/**
 * Модуль «Клуб+» — развитие приложения без переделки основного кода:
 *  • запись на занятия через Telegram-бота, лист ожидания, напоминание за 3 часа («приду / не приду»)
 *  • продление абонементов: список «кому продлевать», напоминание с реквизитами и QR для оплаты
 *  • удержание: ученики, которые перестали ходить, и «позвать обратно»
 *  • оценка занятий учениками (1–5 и комментарий) — рейтинг тренеров
 *  • календарь занятости залов и пересечения аренды с расписанием (в интерфейсе)
 *  • доходы и расходы, прибыль по месяцам и по компаниям
 *  • замена тренера с уведомлением записанных
 *  • ссылка для HR компании (только просмотр, без входа)
 *  • мероприятия клуба: регистрация пар, репетиции, напоминания, итоги в лигу и паспорт танцора
 *  • домашние задания с видео, поздравления с днём рождения, уведомления о баллах лиги
 *  • фото-аватары и настраиваемая Главная
 *
 * Действия регистрируются в clubHandlers_() — api_() ищет их там после HANDLERS и toolHandlers_().
 * Константы основного файла и Tools.gs здесь читаются только внутри функций.
 */

const CLUB_DEFAULTS = {
  bot_book: 'true', bot_rem3: 'true', bot_remHours: 3, bot_fb: 'true', bot_bday: 'true', bot_renew: 'true',
  renew_days: 5, lost_days: 21,
  bday_text: 'С днём рождения, {имя}! 🎉 Желаем лёгкости в каждом шаге, ярких выступлений и радости от танца. Ждём вас на паркете!',
  call_text: 'Здравствуйте, {имя}! Мы скучаем 💃 Давно не виделись на паркете. Хотите, подберём удобное время занятия? Ответьте на это сообщение или запишитесь через «📅 Расписание».',
  pay_link: '', pay_name: '', pay_acc: '', pay_bank: '', pay_bic: '', pay_corr: '', pay_inn: '', pay_kpp: '',
  grade_crit: 'Техника и работа стоп, Осанка и рамка, Музыкальность и ритм, Работа в паре, Артистизм и подача, Старание и прогресс', bot_grade: 'true',
  exp_cats: 'Аренда помещения, Зарплата сотрудников, Реклама, Костюмы и инвентарь, Налоги и банк, Прочее',
};
const FEST_KINDS = { party: 'Корпоративный вечер', tournament: 'Турнир', show: 'Выступление', master: 'Мастер-класс', other: 'Другое' };

function clubSettings_() {
  const S = settings_();
  const o = {};
  Object.keys(CLUB_DEFAULTS).forEach(k => { o[k] = (k in S && S[k] !== '') ? S[k] : CLUB_DEFAULTS[k]; });
  return o;
}
function clubName_() { return settings_().clubName || CLUB_NAME; }
function firstName_(full) { const p = String(full || '').trim().split(/\s+/); return p[1] || p[0] || ''; }
function clubNowHM_() { return Utilities.formatDate(new Date(), tz_(), 'HH:mm'); }
function hm2min_(s) { const m = String(s || '').match(/^(\d{1,2}):(\d{2})/); return m ? +m[1] * 60 + +m[2] : -1; }
function isOn_(v) { return v === true || String(v) === 'true'; }
function clubCanTg_() { return typeof tgToken_ === 'function' && !!tgToken_(); }

/** Подключённые чаты человека. respect — учитывать галку «уведомления». */
function tgChats_(kind, refId, respect) {
  return tbl_('tg').rows.filter(r => r.kind === kind && r.refId === refId && r.chatId && (!respect || r.notify));
}
/** Отправить человеку в Telegram. key — защита от повтора (хранится в botSent_). Возвращает число отправленных. */
function tgNotify_(kind, refId, text, markup, key, sent, respect) {
  if (!clubCanTg_()) return 0;
  if (key && sent && sent[key]) return 0;
  let n = 0;
  const seen = {};
  tgChats_(kind, refId, respect !== false).forEach(r => {
    if (seen[r.chatId]) return; seen[r.chatId] = 1;
    if (tgSend_(r.chatId, text, markup)) { n++; try { update_('tg', r.id, { lastSent: now_() }); } catch (e) { /* не важно */ } }
  });
  if (n && key && sent) sent[key] = today_();
  return n;
}
function clubMenuKb_() {
  return { keyboard: [[{ text: '📅 Расписание' }, { text: '🗓 Мои записи' }], [{ text: '⏳ Остаток часов' }, { text: '🎉 Мероприятия' }], [{ text: '🔑 Войти в приложение' }, { text: '📲 Приложение для Android' }]], resize_keyboard: true };
}
function slotTitle_(s) { return s.title || typeOf_(s.type).name; }
function wdShort_(d) { return TOOL_DAYS[(new Date(d + 'T12:00:00Z').getUTCDay() + 6) % 7]; }
function slotWhen_(s) { return TOOL_DAYS[(new Date(s.date + 'T12:00:00Z').getUTCDay() + 6) % 7] + ' ' + ruDate_(s.date).slice(0, 5) + ' ' + (s.time || ''); }

// ---------------------------------------------------------------------------
// Запись через бота и лист ожидания
// ---------------------------------------------------------------------------
function bookedCount_(slotId) { return tbl_('bookings').rows.filter(b => b.slotId === slotId && bSeat_(b)).length; } // подтверждённые + ждущие подтверждения
function waitList_(slotId) {
  return tbl_('bookings').rows.filter(b => b.slotId === slotId && b.status === 'wait').sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}
/** Открытые слоты на ближайшие дни (сегодняшние — ещё не начавшиеся). */
function slotsAhead_(days) {
  const td = today_(), last = addDays_(td, days), now = hm2min_(clubNowHM_());
  return tbl_('slots').rows.filter(s => s.status === 'open' && s.origin !== 'request' && s.date >= td && s.date <= last && !(s.date === td && hm2min_(s.time) >= 0 && hm2min_(s.time) <= now))
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
}
function joinWait_(clientId, slotId) {
  const s = must_('slots', slotId, 'Занятие');
  const c = must_('clients', clientId, 'Ученик');
  if (s.status !== 'open' || s.date < today_()) throw new Error('Запись на это занятие закрыта');
  const mine = tbl_('bookings').rows.find(b => b.slotId === s.id && b.clientId === clientId && bLive_(b));
  if (mine) throw new Error(mine.status === 'booked' ? 'Вы уже записаны' : mine.status === 'pending' ? 'Заявка уже отправлена и ждёт подтверждения' : 'Вы уже в листе ожидания');
  if (bookedCount_(s.id) < (s.capacity || 1)) { const id = book_({ role: 'client', clientId }, { slotId: s.id }); return { booked: true, pending: find_('bookings', id).status === 'pending', id }; }
  const id = insert_('bookings', { slotId: s.id, clientId, clientName: c.name, status: 'wait' });
  return { wait: true, id, pos: waitList_(s.id).findIndex(b => b.id === id) + 1 };
}
/** Освободилось место — первого из листа ожидания записываем и сообщаем ему. Вызывается из cancelBooking_. */
function clubSeatFreed_(s) {
  try {
    if (!s || s.status !== 'open' || s.date < today_()) return;
    let free = (s.capacity || 1) - bookedCount_(s.id);
    const wl = waitList_(s.id);
    while (free > 0 && wl.length) {
      const b = wl.shift();
      free--;
      if (bookConfirmOn_()) { // заявку из листа ожидания тоже подтверждает тренер или менеджер
        update_('bookings', b.id, { status: 'pending' });
        tgNotify_('client', b.clientId, '🎉 Освободилось место на <b>' + tgEsc_(slotTitle_(s)) + '</b>, ' + slotWhen_(s) + '!\nЗаявка передана тренеру — пришлём подтверждение.',
          { inline_keyboard: [[{ text: '❌ Отказаться', callback_data: 'cx:' + b.id }]] }, null, null, false);
        bookingAsk_(find_('bookings', b.id), s);
        continue;
      }
      update_('bookings', b.id, { status: 'booked' });
      tgNotify_('client', b.clientId, '🎉 Освободилось место — вы записаны!\n<b>' + tgEsc_(slotTitle_(s)) + '</b>, ' + slotWhen_(s) + ', тренер ' + tgEsc_(s.trainerName) + '.\nЕсли не сможете прийти — отмените запись, чтобы место досталось следующему.',
        { inline_keyboard: [[{ text: '❌ Отменить запись', callback_data: 'cx:' + b.id }]] }, null, null, false);
    }
  } catch (e) { /* запись уже отменена — уведомление не критично */ }
}
/** Слот отменили или заменили тренера — сообщаем записанным. Вызывается из cancelSlot_. */
function clubSlotCancelled_(s, bookings) {
  try {
    const msg = '⚠️ Занятие <b>' + tgEsc_(slotTitle_(s)) + '</b> ' + slotWhen_(s) + ' отменено. Приносим извинения! Выберите другое время: «📅 Расписание».';
    bookings.filter(b => bLive_(b)).forEach(b => tgNotify_('client', b.clientId, msg, null, null, null, false));
  } catch (e) { /* без бота */ }
}
function joinWaitApi_(user, p) {
  const cid = user.role === 'client' ? user.clientId : req_(p.clientId, 'Выберите ученика');
  return joinWait_(cid, req_(p.slotId, 'Выберите занятие'));
}

/** Текст и кнопки расписания для ученика в боте. */
/** Свободные окна тренеров для ученика (бот): [{w, a, b}] на 14 дней. */
function botFreeWins_() {
  const td = today_(), till = addDays_(td, 14), nowMin = hm_(Utilities.formatDate(new Date(), tz_(), 'HH:mm'));
  const TR = {}; tbl_('trainers').rows.forEach(t => { TR[t.id] = t; });
  const out = [];
  tbl_('avail').rows.filter(w => w.date >= td && w.date <= till && TR[w.trainerId] && TR[w.trainerId].active)
    .forEach(w => availFree_(w, w.date === td ? nowMin + 60 : null).filter(p => p[1] - p[0] >= 60).forEach(p => out.push({ w, a: p[0], b: p[1] })));
  return out.sort((x, y) => (x.w.date + mh_(x.a)).localeCompare(y.w.date + mh_(y.a)));
}
const IND_BTN_ = cid => [{ text: '🧑‍🏫 Индивидуально с тренером (свободное время)', callback_data: 'iv:' + cid }];
function botScheduleMsg_(clientId) {
  const c = find_('clients', clientId);
  const list = slotsAhead_(7).slice(0, 14);
  const hasInd = botFreeWins_().length > 0;
  if (!list.length) return hasInd ? { text: 'На ближайшую неделю групповых занятий нет, но у тренеров есть свободное время для индивидуальных занятий 👇', markup: { inline_keyboard: [IND_BTN_(clientId)] } }
    : { text: 'На ближайшую неделю открытых занятий нет. Загляните позже!' };
  const mine = {};
  tbl_('bookings').rows.forEach(b => { if (b.clientId === clientId && bLive_(b)) mine[b.slotId] = b; });
  const rows = list.map(s => {
    const b = mine[s.id], free = (s.capacity || 1) - bookedCount_(s.id);
    const lbl = slotWhen_(s) + ' ' + slotTitle_(s);
    if (b && b.status === 'booked') return [{ text: '✅ ' + lbl + ' — отменить', callback_data: 'cx:' + b.id }];
    if (b && b.status === 'pending') return [{ text: '🕓 ' + lbl + ' — ждёт подтверждения, отменить', callback_data: 'cx:' + b.id }];
    if (b) return [{ text: '⏳ ' + lbl + ' — выйти из ожидания', callback_data: 'cx:' + b.id }];
    if (free > 0) return [{ text: '➕ ' + lbl + ' (мест: ' + free + ')', callback_data: 'bk:' + s.id + ':' + clientId }];
    return [{ text: '⏳ ' + lbl + ' — мест нет, в ожидание', callback_data: 'wt:' + s.id + ':' + clientId }];
  });
  if (hasInd) rows.push(IND_BTN_(clientId));
  return { text: '📅 <b>Расписание на неделю</b>' + (c ? ' · ' + tgEsc_(c.name) : '') + '\n✅ — вы записаны, 🕓 — заявка ждёт подтверждения тренера, ⏳ — лист ожидания. Нажмите на занятие, чтобы записаться или отменить.\n' +
    list.map(s => '• ' + slotWhen_(s) + ' — ' + tgEsc_(slotTitle_(s)) + ', ' + tgEsc_(s.trainerName)).join('\n'), markup: { inline_keyboard: rows } };
}
function botMyMsg_(clientId) {
  const td = today_();
  const S = {}; tbl_('slots').rows.forEach(s => { S[s.id] = s; });
  const bs = tbl_('bookings').rows.filter(b => b.clientId === clientId && bLive_(b) && S[b.slotId] && S[b.slotId].date >= td && S[b.slotId].status === 'open')
    .sort((a, b) => (S[a.slotId].date + S[a.slotId].time).localeCompare(S[b.slotId].date + S[b.slotId].time));
  if (!bs.length) return { text: 'Ближайших записей нет. Записаться: «📅 Расписание».' };
  return { text: '🗓 <b>Мои записи</b>\n' + bs.map(b => '• ' + slotWhen_(S[b.slotId]) + ' — ' + tgEsc_(slotTitle_(S[b.slotId])) + (b.status === 'wait' ? ' (лист ожидания, №' + (waitList_(b.slotId).findIndex(x => x.id === b.id) + 1) + ')' : b.status === 'pending' ? ' (🕓 ждёт подтверждения)' : '')).join('\n'),
    markup: { inline_keyboard: bs.slice(0, 10).map(b => [{ text: '❌ Отменить: ' + slotWhen_(S[b.slotId]), callback_data: 'cx:' + b.id }]) } };
}
/** Обработка текста в боте (кнопки меню, команды, комментарий к оценке). true — обработано. */
function clubBotText_(chatId, text, mine) {
  const C = clubSettings_();
  const clients = mine.filter(r => r.kind === 'client');
  const props = PropertiesService.getScriptProperties();
  // комментарий к недавней оценке
  const pend = props.getProperty('fbc:' + chatId);
  if (pend && text.charAt(0) !== '/' && !/^(📅|🗓|⏳|🎉|🔑|📲)/.test(text)) {
    props.deleteProperty('fbc:' + chatId);
    const [fid, exp] = pend.split('|');
    if (Date.now() < +exp && find_('feedback', fid)) { update_('feedback', fid, { comment: text.slice(0, 1000) }); tgSend_(chatId, 'Спасибо! Передали ваш отзыв в клуб 🙏'); return true; }
  }
  const one = (fn, emptyMsg) => {
    if (!clients.length) { tgSend_(chatId, emptyMsg || 'Эта функция для учеников клуба.'); return true; }
    clients.forEach(r => { const m = fn(r.refId); tgSend_(chatId, m.text, m.markup); });
    return true;
  };
  if (/^\/(schedule|book|расписание)|^📅/i.test(text)) {
    if (!isOn_(C.bot_book)) { tgSend_(chatId, 'Запись через бота пока выключена. Запишитесь в приложении клуба.'); return true; }
    return one(botScheduleMsg_);
  }
  if (/^\/(my|мои)|^🗓/i.test(text)) return one(botMyMsg_);
  if (/^⏳/.test(text)) { tgSend_(chatId, mine.map(botBalance_).join('\n\n')); return true; }
  if (/^\/(events|мероприятия)|^🎉/i.test(text)) return one(botFestsMsg_);
  if (/^\/(login|вход)|^🔑/i.test(text)) { botLogin_(chatId, mine); return true; }
  if (/^\/(apk|android|app)|^📲/i.test(text)) { botApk_(chatId); return true; }
  if (/^\/menu/.test(text)) { tgSend_(chatId, 'Меню внизу экрана 👇', clubMenuKb_()); return true; }
  return false;
}
function tgAnswer_(cq, text) { try { tgCall_('answerCallbackQuery', { callback_query_id: cq.id, text: String(text || '').slice(0, 190) }); } catch (e) { /* не важно */ } }
function tgEdit_(cq, m) {
  try { tgCall_('editMessageText', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, text: m.text, parse_mode: 'HTML', reply_markup: m.markup || { inline_keyboard: [] }, disable_web_page_preview: true }); }
  catch (e) { tgSend_(String(cq.message.chat.id), m.text, m.markup); }
}
/** Нажатие кнопки под сообщением бота. */
function clubCallback_(cq) {
  if (!cq || !cq.message) return;
  const chatId = String(cq.message.chat.id);
  const d = String(cq.data || '').split(':');
  const mine = tbl_('tg').rows.filter(r => r.chatId === chatId && r.kind !== 'pending');
  const own = cid => mine.some(r => r.kind === 'client' && r.refId === cid);
  try {
    if (d[0] === 'bk' || d[0] === 'wt') {
      if (!own(d[2])) return tgAnswer_(cq, 'Это не ваша запись');
      const r = joinWait_(d[2], d[1]);
      tgAnswer_(cq, r.pending ? '🕓 Заявка отправлена — тренер подтвердит, пришлём сообщение' : r.booked ? '✅ Вы записаны!' : '⏳ Вы в листе ожидания, №' + r.pos + '. Сообщим, если место освободится');
      return tgEdit_(cq, botScheduleMsg_(d[2]));
    }
    if (d[0] === 'cx') {
      const b = find_('bookings', d[1]);
      if (!b || !own(b.clientId)) return tgAnswer_(cq, 'Запись не найдена');
      if (b.status === 'cancelled') return tgAnswer_(cq, 'Запись уже отменена');
      const wasStatus = b.status; // cancelBooking_ меняет тот же объект в кэше — запоминаем до вызова
      cancelBooking_({ role: 'client', clientId: b.clientId }, { id: b.id });
      tgAnswer_(cq, wasStatus === 'wait' ? 'Вы вышли из листа ожидания' : wasStatus === 'pending' ? 'Заявка отменена' : 'Запись отменена. Спасибо, что предупредили!');
      const isList = /Расписание на неделю/.test(cq.message.text || '');
      const isMy = /Мои записи/.test(cq.message.text || '');
      if (isList) return tgEdit_(cq, botScheduleMsg_(b.clientId));
      if (isMy) return tgEdit_(cq, botMyMsg_(b.clientId));
      return tgEdit_(cq, { text: (cq.message.text || '') + '\n\n❌ Вы отменили запись.' });
    }
    if (d[0] === 'ba' || d[0] === 'bd') { // заявка ученика: подтвердить / отклонить (тренер занятия, менеджер, администратор)
      const b = find_('bookings', d[1]);
      const sl = b && find_('slots', b.slotId);
      if (!b || !sl) return tgAnswer_(cq, 'Заявка не найдена');
      const U = {}; tbl_('users').rows.forEach(u => { U[u.id] = u; });
      const who = mine.map(r => r.kind === 'trainer' && r.refId === sl.trainerId ? { role: 'trainer', trainerId: r.refId, name: nameOf_('trainers', r.refId) }
        : r.kind === 'user' && U[r.refId] && U[r.refId].active && (U[r.refId].role === 'admin' || U[r.refId].role === 'manager') ? U[r.refId] : null).filter(Boolean)[0];
      if (!who) return tgAnswer_(cq, 'Подтверждать может тренер этого занятия или менеджер');
      try { _auditWho = { id: who.id || '', role: who.role, via: 'Telegram' }; bookingDecide_(b.id, d[0] === 'ba', who.name || who.login, ''); }
      catch (e) { tgAnswer_(cq, e.message); return tgEdit_(cq, { text: tgEsc_(cq.message.text || '') + '\n\nℹ️ ' + tgEsc_(e.message) }); }
      tgAnswer_(cq, d[0] === 'ba' ? '✅ Подтверждено, ученику отправлено сообщение' : 'Заявка отклонена, ученик получил сообщение');
      if (_askClosed[String(cq.message.chat.id) + ':' + cq.message.message_id]) return; // сообщения у всех уже обновлены
      return tgEdit_(cq, { text: tgEsc_(cq.message.text || '') + '\n\n' + (d[0] === 'ba' ? '✅ Подтвердил(а): ' : '✖ Отклонил(а): ') + tgEsc_(who.name || who.login) });
    }
    // индивидуальное занятие в свободное время тренера: окно → начало → длительность → заявка
    if (d[0] === 'iv') {
      if (!own(d[1])) return tgAnswer_(cq, 'Не найдено');
      const fw = botFreeWins_().slice(0, 16);
      tgAnswer_(cq, '');
      if (!fw.length) return tgEdit_(cq, { text: 'Сейчас у тренеров нет свободного времени для индивидуальных занятий. Загляните позже!', markup: { inline_keyboard: [[{ text: '« К расписанию', callback_data: 'sch:' + d[1] }]] } });
      return tgEdit_(cq, { text: '🧑‍🏫 <b>Индивидуально с тренером</b>\nВыберите свободное время — дальше укажете начало и длительность, тренер подтвердит заявку.',
        markup: { inline_keyboard: fw.map(x => [{ text: wdShort_(x.w.date) + ' ' + x.w.date.slice(8) + '.' + x.w.date.slice(5, 7) + ' · ' + mh_(x.a) + '–' + mh_(x.b) + ' · ' + x.w.trainerName, callback_data: 'iw:' + x.w.id + ':' + d[1] }]).concat([[{ text: '« К расписанию', callback_data: 'sch:' + d[1] }]]) } });
    }
    if (d[0] === 'iw' || d[0] === 'is') {
      const cid = d[0] === 'iw' ? d[2] : d[3];
      if (!own(cid)) return tgAnswer_(cq, 'Не найдено');
      const w = find_('avail', d[1]);
      const part = w && availFree_(w).filter(p => p[1] - p[0] >= 60);
      if (!w || !part.length) { tgAnswer_(cq, 'Это время уже заняли'); return tgEdit_(cq, { text: 'Это время уже заняли — выберите другое.', markup: { inline_keyboard: [[{ text: '🧑‍🏫 Другое время', callback_data: 'iv:' + cid }]] } }); }
      tgAnswer_(cq, '');
      const head = '🧑‍🏫 <b>' + tgEsc_(w.trainerName) + '</b>, ' + wdShort_(w.date) + ' ' + w.date.slice(8) + '.' + w.date.slice(5, 7) + (w.hall ? ', ' + tgEsc_(w.hall) : '');
      if (d[0] === 'iw') { // выбор начала: каждые 30 минут
        const st = [];
        part.forEach(p => { for (let t = p[0]; t + 60 <= p[1] && st.length < 16; t += 30) st.push(t); });
        const kb = []; for (let i = 0; i < st.length; i += 4) kb.push(st.slice(i, i + 4).map(t => ({ text: mh_(t), callback_data: 'is:' + w.id + ':' + mh_(t).replace(':', '') + ':' + cid })));
        kb.push([{ text: '« Другое время', callback_data: 'iv:' + cid }]);
        return tgEdit_(cq, { text: head + '\nВо сколько начать?', markup: { inline_keyboard: kb } });
      }
      const a = +d[2].slice(0, 2) * 60 + +d[2].slice(2), p = part.find(q => q[0] <= a && a < q[1]);
      const durs = [60, 90, 120].filter(n => p && a + n <= p[1]);
      return tgEdit_(cq, { text: head + ', начало в ' + mh_(a) + '\nСколько заниматься?', markup: { inline_keyboard: [durs.map(n => ({ text: n === 60 ? '1 час' : n === 90 ? '1,5 часа' : '2 часа', callback_data: 'ir:' + w.id + ':' + d[2] + ':' + n + ':' + cid }))].concat([[{ text: '« Другое время', callback_data: 'iv:' + cid }]]) } });
    }
    if (d[0] === 'ir') {
      const cid = d[4];
      if (!own(cid)) return tgAnswer_(cq, 'Не найдено');
      const w = find_('avail', d[1]);
      if (!w) return tgAnswer_(cq, 'Это время уже недоступно');
      try {
        requestInd_({ role: 'client', clientId: cid, name: nameOf_('clients', cid) }, { trainerId: w.trainerId, date: w.date, time: d[2].slice(0, 2) + ':' + d[2].slice(2), hours: +d[3] / 60 });
      } catch (e) { tgAnswer_(cq, e.message); return tgEdit_(cq, { text: '⚠️ ' + tgEsc_(e.message), markup: { inline_keyboard: [[{ text: '🧑‍🏫 Выбрать другое время', callback_data: 'iv:' + cid }]] } }); }
      const pend = bookConfirmOn_();
      tgAnswer_(cq, pend ? '🕓 Заявка отправлена тренеру' : '✅ Вы записаны!');
      return tgEdit_(cq, { text: (pend ? '🕓 <b>Заявка отправлена</b>' : '✅ <b>Вы записаны</b>') + '\nИндивидуальное занятие: ' + tgEsc_(w.trainerName) + ', ' + wdShort_(w.date) + ' ' + w.date.slice(8) + '.' + w.date.slice(5, 7) + ' в ' + d[2].slice(0, 2) + ':' + d[2].slice(2) + ', ' + (+d[3] / 60).toString().replace('.', ',') + ' ч.' + (pend ? '\nКогда тренер подтвердит — пришлём сообщение.' : ''),
        markup: { inline_keyboard: [[{ text: '🗓 Мои записи', callback_data: 'my:' + cid }]] } });
    }
    if (d[0] === 'my') {
      if (!own(d[1])) return tgAnswer_(cq, 'Не найдено');
      tgAnswer_(cq, '');
      const m = botMyMsg_(d[1]); return tgSend_(chatId, m.text, m.markup);
    }
    if (d[0] === 'sch') {
      if (!own(d[1])) return tgAnswer_(cq, 'Не найдено');
      tgAnswer_(cq, '');
      const m = botScheduleMsg_(d[1]); return tgSend_(chatId, m.text, m.markup);
    }
    if (d[0] === 'ok') { tgAnswer_(cq, 'Ждём вас! 💃'); return tgEdit_(cq, { text: (cq.message.text || '') + '\n\n✅ Вы подтвердили, что придёте.' }); }
    if (d[0] === 'fb') {
      const l = find_('lessons', d[1]);
      if (!l || !own(l.clientId)) return tgAnswer_(cq, 'Занятие не найдено');
      const score = Math.min(5, Math.max(1, parseInt(d[2], 10) || 0));
      const ex = tbl_('feedback').rows.find(f => f.lessonId === l.id);
      const o = { date: l.date, clientId: l.clientId, clientName: l.clientName, trainerId: l.trainerId, trainerName: l.trainerName, lessonId: l.id, score };
      const fid = ex ? (update_('feedback', ex.id, o), ex.id) : insert_('feedback', o);
      PropertiesService.getScriptProperties().setProperty('fbc:' + chatId, fid + '|' + (Date.now() + 3 * 3600 * 1000));
      tgAnswer_(cq, 'Спасибо за оценку!');
      return tgEdit_(cq, { text: (cq.message.text || '') + '\n\nВаша оценка: ' + '★'.repeat(score) + '☆'.repeat(5 - score) + '\nЕсли хотите, напишите пару слов о занятии одним сообщением — передадим в клуб.' });
    }
    if (d[0] === 'fr') {
      if (!own(d[2])) return tgAnswer_(cq, 'Не найдено');
      festRegister_(d[1], d[2], '');
      tgAnswer_(cq, '🎉 Вы зарегистрированы!');
      return tgEdit_(cq, botFestsMsg_(d[2]));
    }
    if (d[0] === 'fx') {
      const g = find_('regs', d[1]);
      if (!g || !own(g.clientId)) return tgAnswer_(cq, 'Не найдено');
      update_('regs', g.id, { status: 'cancelled' });
      tgAnswer_(cq, 'Регистрация отменена');
      return tgEdit_(cq, botFestsMsg_(g.clientId));
    }
    tgAnswer_(cq, '');
  } catch (e) { tgAnswer_(cq, e.message || 'Не получилось'); }
}

// ---------------------------------------------------------------------------
// Вход в приложение без пароля: одноразовая ссылка в Telegram
// ---------------------------------------------------------------------------
function appLink_() { return String(settings_().app_link || '').trim().replace(/\/+$/, '') || 'https://corpdance.ru'; }
function usersOfTg_(r) {
  const U = tbl_('users').rows.filter(u => u.active);
  if (r.kind === 'user') return U.filter(u => u.id === r.refId);
  if (r.kind === 'trainer') return U.filter(u => u.role === 'trainer' && u.trainerId === r.refId);
  if (r.kind === 'client') return U.filter(u => u.role === 'client' && u.clientId === r.refId);
  return [];
}
function botLogin_(chatId, mine) {
  const seen = {};
  const users = [];
  mine.forEach(r => usersOfTg_(r).forEach(u => { if (!seen[u.id]) { seen[u.id] = 1; users.push(u); } }));
  if (!users.length) return tgSend_(chatId, 'У вас пока нет входа в приложение клуба. Попросите администратора открыть доступ — потом нажмите «🔑 Войти в приложение» ещё раз.');
  const base = appLink_();
  if (!base) return tgSend_(chatId, 'Адрес приложения не настроен. Сообщите администратору.');
  const cache = CacheService.getScriptCache();
  const rows = users.slice(0, 4).map(u => {
    const code = newId_(16) + newId_(16);
    cache.put('lc_' + code, u.id, 900);
    return [{ text: '🔑 ' + (users.length > 1 ? u.name + ' — ' : '') + 'Открыть приложение', url: base + (base.indexOf('?') >= 0 ? '&' : '?') + 'code=' + code }];
  });
  return tgSend_(chatId, 'Нажмите кнопку — приложение откроется сразу, без логина и пароля.\nСсылка одноразовая и действует 15 минут. Не пересылайте её никому.', { inline_keyboard: rows });
}
const APK_URL = 'https://github.com/SBrazhnik/dance/releases/latest/download/DanceClub.apk';
function botApk_(chatId) {
  const site = String(settings_().app_link || '').trim();
  return tgSend_(chatId, '📲 <b>Приложение клуба для Android</b>\n1. Нажмите кнопку ниже — скачается файл DanceClub.apk.\n2. Откройте его и нажмите «Установить». Если телефон спросит — разрешите установку из этого источника.\n3. Войдите: логин и пароль или кнопка «🔑 Войти в приложение» здесь в боте.' +
    (site ? '\n\nНа iPhone приложение не ставится — откройте ' + tgEsc_(site) + ' в Safari и выберите «Поделиться → На экран „Домой“».' : ''),
    { inline_keyboard: [[{ text: '⬇️ Скачать приложение (APK)', url: String(settings_().apk_link || '').trim() || APK_URL }]] });
}
function loginByCode_(p) {
  const code = String(p.code || '').replace(/[^A-Za-z0-9]/g, '');
  const cache = CacheService.getScriptCache();
  const uid = code.length >= 20 ? cache.get('lc_' + code) : null;
  if (!uid) throw new Error('Ссылка для входа устарела или уже использована. Запросите новую в боте: «🔑 Войти в приложение».');
  cache.remove('lc_' + code);
  const u = find_('users', uid);
  if (!u || !u.active) throw new Error('Доступ к приложению отключён');
  return newSession_(u);
}

// ---------------------------------------------------------------------------
// Периодические задачи бота: каждые ~10 минут (из botPoll) и раз в день (из botDailyRun_)
// ---------------------------------------------------------------------------
function clubTick_() {
  try { presenceSweep_(); } catch (e) { /* не важно */ }
  const props = PropertiesService.getScriptProperties();
  const last = Number(props.getProperty('clubTick') || 0);
  if (Date.now() - last < 9 * 60 * 1000) return;
  props.setProperty('clubTick', String(Date.now()));
  withLock_(() => { Object.keys(_cache).forEach(k => delete _cache[k]); clubTickRun_(); });
}
function clubTickRun_() {
  if (!clubCanTg_()) return { sent: 0 };
  const C = clubSettings_(), td = today_(), now = hm2min_(clubNowHM_());
  const sent = botSent_();
  let n = 0;
  if (isOn_(C.bot_rem3)) {
    const ahead = (+C.bot_remHours || 3) * 60;
    tbl_('slots').rows.filter(s => s.date === td && s.status === 'open').forEach(s => {
      const st = hm2min_(s.time);
      if (st < 0 || st <= now || st - now > ahead) return;
      tbl_('bookings').rows.filter(b => b.slotId === s.id && b.status === 'booked').forEach(b => {
        n += tgNotify_('client', b.clientId, '⏰ Сегодня в <b>' + s.time + '</b> — ' + tgEsc_(slotTitle_(s)) + ', тренер ' + tgEsc_(s.trainerName) + '.\nВы придёте?',
          { inline_keyboard: [[{ text: '✅ Приду', callback_data: 'ok:' + b.id }, { text: '❌ Не приду', callback_data: 'cx:' + b.id }]] }, 'r3:' + b.id, sent);
      });
    });
  }
  if (isOn_(C.bot_fb)) {
    const yd = addDays_(td, -1);
    const recent = addDays_(td, -2);
    tbl_('lessons').rows.filter(l => l.clientId && (l.date === td || l.date === yd) && String(l.createdAt).slice(0, 10) >= recent).forEach(l => {
      if (sent['fb:' + l.id] || sent['fbd:' + l.clientId + ':' + l.date]) return;
      const st = hm2min_(l.time);
      const end = st >= 0 ? st + Math.round((+l.hours || 1) * 60) : 20 * 60;
      if (l.date === td && end + 15 > now) return;
      const k = tgNotify_('client', l.clientId, '⭐ Как прошло занятие ' + ruDate_(l.date) + ' с тренером ' + tgEsc_(l.trainerName) + '? Оцените, пожалуйста — это поможет клубу стать лучше.',
        { inline_keyboard: [[1, 2, 3, 4, 5].map(x => ({ text: x + '★', callback_data: 'fb:' + l.id + ':' + x }))] }, 'fb:' + l.id, sent);
      if (k) { sent['fbd:' + l.clientId + ':' + l.date] = td; n += k; }
    });
  }
  botSentSave_(sent);
  return { sent: n };
}
/** Ежедневные: дни рождения, срок абонемента, мероприятия и репетиции завтра. Вызывается из botDailyRun_. */
function clubDaily_(sent) {
  if (!clubCanTg_()) return 0;
  const C = clubSettings_(), td = today_(), tm = addDays_(td, 1), club = tgEsc_(clubName_());
  let n = 0;
  if (isOn_(C.bot_bday)) {
    const md = td.slice(5);
    const tpl = String(C.bday_text || CLUB_DEFAULTS.bday_text);
    [['client', 'clients'], ['trainer', 'trainers']].forEach(k => tbl_(k[1]).rows.filter(x => x.active && String(x.birthDate || '').slice(5) === md)
      .forEach(x => { n += tgNotify_(k[0], x.id, '🎂 ' + tgEsc_(tpl.replace(/\{имя\}/g, firstName_(x.name))) + '\n— ' + club, null, 'bd:' + k[0] + ':' + x.id + ':' + td.slice(0, 4), sent); }));
  }
  if (isOn_(C.bot_renew)) {
    const days = +C.renew_days || 5;
    renewals_().filter(r => r.reason === 'date').forEach(r => {
      n += tgNotify_('client', r.clientId, '📆 Абонемент «' + tgEsc_(r.title) + '» действует до ' + ruDate_(r.endDate) + ', осталось ' + num_(r.remaining) + ' ч. Успейте позаниматься или продлите абонемент.' + payText_(r) + '\n— ' + club,
        null, 'ends:' + r.subId + ':' + (daysBetween_(td, r.endDate) <= 1 ? '1' : days), sent);
    });
  }
  // мероприятия и репетиции завтра
  tbl_('fests').rows.filter(f => f.status !== 'done' && f.status !== 'cancelled').forEach(f => {
    const regs = tbl_('regs').rows.filter(g => g.festId === f.id && g.status !== 'cancelled');
    const plan = parseJson_(f.plan, []) || [];
    const msgs = [];
    if (f.date === tm) msgs.push(['fest', '🎉 Завтра — <b>' + tgEsc_(f.title) + '</b>' + (f.time ? ' в ' + f.time : '') + (f.place ? ', ' + tgEsc_(f.place) : '') + '. Ждём вас!']);
    plan.forEach((p, i) => { if (p.date === tm) msgs.push(['reh' + i, '🩰 Завтра репетиция к «' + tgEsc_(f.title) + '»' + (p.time ? ' в ' + p.time : '') + (p.title ? ': ' + tgEsc_(p.title) : '') + '.']); });
    msgs.forEach(m => regs.forEach(g => { n += tgNotify_('client', g.clientId, m[1] + '\n— ' + club, null, 'fest:' + f.id + ':' + m[0] + ':' + g.clientId, sent); }));
  });
  return n;
}

// ---------------------------------------------------------------------------
// Продление абонементов и оплата
// ---------------------------------------------------------------------------
function payText_(r) {
  const C = clubSettings_();
  const parts = [];
  if (C.pay_link) parts.push('Оплатить по СБП: ' + C.pay_link);
  else if (C.pay_acc && C.pay_bic) parts.push('Оплата по реквизитам: ' + tgEsc_(C.pay_name) + ', р/с ' + C.pay_acc + ', БИК ' + C.pay_bic + (r && r.price ? ', сумма ' + r.price + ' ₽' : ''));
  return parts.length ? '\n' + parts.join('\n') : '';
}
/** Кому продлевать: мало часов, часы закончились или скоро конец срока; без нового активного абонемента. */
function renewals_() {
  const C = clubSettings_(), S = settings_(), td = today_(), used = usage_();
  const lim = Number(S.lowHours || 2), days = +C.renew_days || 5;
  const views = tbl_('subs').rows.filter(s => (s.status || 'active') === 'active').map(s => subView_(s, used, S, td));
  const sent = botSent_();
  const C2 = {}; tbl_('clients').rows.forEach(c => { C2[c.id] = c; });
  const out = [];
  views.forEach(v => {
    if (!C2[v.clientId] || !C2[v.clientId].active) return;
    let reason = '';
    if (v.remaining <= 0) reason = 'ended';
    else if (v.endDate && v.endDate < td) reason = 'expired';
    else if (v.endDate && daysBetween_(td, v.endDate) <= days) reason = 'date';
    else if (v.remaining <= lim) reason = 'low';
    if (!reason) return;
    const fresh = views.some(o => o.id !== v.id && o.clientId === v.clientId && o.remaining > lim && (!o.endDate || o.endDate >= td) && o.startDate >= v.startDate);
    if (fresh) return;
    if (reason === 'expired' && daysBetween_(v.endDate, td) > 45) return;
    if (reason === 'ended' && String(v.endDate || '9999') < addDays_(td, -45)) return;
    const last = Object.keys(sent).filter(k => k.indexOf('renew:' + v.id) === 0).map(k => sent[k]).sort().pop() || '';
    out.push({ subId: v.id, clientId: v.clientId, name: C2[v.clientId].name, phone: C2[v.clientId].phone, company: companyOf_(C2[v.clientId]), title: v.title || (v.hours + ' ч'),
      hours: v.hours, remaining: v.remaining, endDate: v.endDate, price: +v.price || 0, trainerName: v.trainerName, reason, tg: tgChats_('client', v.clientId, false).length > 0, lastRemind: last });
  });
  const order = { ended: 0, expired: 1, low: 2, date: 3 };
  return out.sort((a, b) => order[a.reason] - order[b.reason] || a.remaining - b.remaining);
}
function renewRemind_(user, p) {
  const r = renewals_().find(x => x.subId === p.subId) || (() => {
    const s = must_('subs', p.subId, 'Абонемент'); const v = subView_(s, usage_(), settings_(), today_());
    return { subId: s.id, clientId: s.clientId, name: s.clientName, title: s.title || s.hours + ' ч', remaining: v.remaining, endDate: s.endDate, price: +s.price || 0 };
  })();
  if (!clubCanTg_()) throw new Error('Сначала подключите Telegram-бота');
  const text = String(p.text || '').trim() || ('Здравствуйте, ' + firstName_(r.name) + '! ' + (r.remaining > 0 ? 'В абонементе «' + r.title + '» осталось ' + num_(r.remaining) + ' ч.' : 'Часы в абонементе «' + r.title + '» закончились.') + ' Продлим, чтобы не прерывать занятия?');
  const n = tgNotify_('client', r.clientId, '💳 ' + tgEsc_(text) + payText_(r) + '\n— ' + tgEsc_(clubName_()), null, null, null, false);
  if (!n) throw new Error('Ученик не подключил бота — позвоните или напишите ему');
  const sent = botSent_(); sent['renew:' + r.subId + ':' + Date.now()] = today_(); botSentSave_(sent);
  return n;
}
function savePay_(user, p) {
  ['pay_link', 'pay_name', 'pay_acc', 'pay_bank', 'pay_bic', 'pay_corr', 'pay_inn', 'pay_kpp', 'renew_days', 'bot_renew'].forEach(k => { if (k in p) setSetting_(k, String(p[k]).trim()); });
  return true;
}

// ---------------------------------------------------------------------------
// Удержание: кто перестал ходить
// ---------------------------------------------------------------------------
function clubCalls_() { return parseJson_(PropertiesService.getScriptProperties().getProperty('clubCalls'), {}) || {}; }
function lost_(days) {
  const C = clubSettings_();
  days = +days || +C.lost_days || 21;
  const td = today_(), used = usage_(), S = settings_();
  const last = {}, lastTr = {}, visits = {};
  tbl_('lessons').rows.forEach(l => {
    if (!l.clientId) return;
    if (l.date >= addDays_(td, -120)) visits[l.clientId] = (visits[l.clientId] || 0) + 1;
    if (!last[l.clientId] || l.date > last[l.clientId]) { last[l.clientId] = l.date; lastTr[l.clientId] = l.trainerName; }
  });
  const subOk = {};
  tbl_('subs').rows.forEach(s => { const v = subView_(s, used, S, td); if (v.state === 'ok' || v.state === 'low') subOk[s.clientId] = v; });
  const calls = clubCalls_();
  const row = (c, kind) => ({ id: c.id, name: c.name, phone: c.phone, company: companyOf_(c), last: last[c.id] || '', days: last[c.id] ? daysBetween_(last[c.id], td) : null,
    trainer: lastTr[c.id] || '', visits: visits[c.id] || 0, remaining: subOk[c.id] ? subOk[c.id].remaining : 0, kind, tg: tgChats_('client', c.id, false).length > 0, called: calls[c.id] || '' });
  const withSub = [], gone = [];
  tbl_('clients').rows.filter(c => c.active).forEach(c => {
    const l = last[c.id];
    if (subOk[c.id]) { if (!l || daysBetween_(l, td) >= days) withSub.push(row(c, 'sub')); }
    else if (l && daysBetween_(l, td) >= days && l >= addDays_(td, -120)) gone.push(row(c, 'gone'));
  });
  const by = (a, b) => (b.days === null ? 9999 : b.days) - (a.days === null ? 9999 : a.days);
  return { days, withSub: withSub.sort(by), gone: gone.sort(by) };
}
function lostCall_(user, p) {
  const c = must_('clients', p.clientId, 'Ученик');
  const C = clubSettings_();
  const text = String(p.text || '').trim() || String(C.call_text).replace(/\{имя\}/g, firstName_(c.name));
  let n = 0;
  if (!p.markOnly) {
    if (!clubCanTg_()) throw new Error('Сначала подключите Telegram-бота');
    n = tgNotify_('client', c.id, tgEsc_(text) + '\n— ' + tgEsc_(clubName_()), isOn_(C.bot_book) ? { inline_keyboard: [[{ text: '📅 Посмотреть расписание', callback_data: 'sch:' + c.id }]] } : null, null, null, false);
    if (!n) throw new Error('Ученик не подключил бота — позвоните ему');
  }
  const calls = clubCalls_(); calls[c.id] = today_();
  PropertiesService.getScriptProperties().setProperty('clubCalls', JSON.stringify(calls));
  if (p.textTpl) setSetting_('call_text', String(p.textTpl).slice(0, 1000));
  return n;
}

// ---------------------------------------------------------------------------
// Оценки занятий
// ---------------------------------------------------------------------------
function ratings_(p) {
  const to = isDate_(p && p.to) ? p.to : today_(), from = isDate_(p && p.from) ? p.from : addDays_(to, -90);
  const list = tbl_('feedback').rows.filter(f => f.date >= from && f.date <= to && +f.score);
  const by = {};
  list.forEach(f => {
    const o = by[f.trainerId] || (by[f.trainerId] = { id: f.trainerId, name: f.trainerName, n: 0, sum: 0, dist: [0, 0, 0, 0, 0], comments: [] });
    o.n++; o.sum += +f.score; o.dist[+f.score - 1]++;
    if (f.comment) o.comments.push({ date: f.date, score: +f.score, text: f.comment, client: f.clientName });
  });
  const trainers = Object.keys(by).map(k => by[k]).map(o => Object.assign(o, { avg: Math.round(o.sum / o.n * 10) / 10, comments: o.comments.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8) }))
    .sort((a, b) => b.avg - a.avg || b.n - a.n);
  const all = list.length ? Math.round(list.reduce((a, f) => a + +f.score, 0) / list.length * 10) / 10 : 0;
  const rows = list.slice().sort((a, b) => b.date.localeCompare(a.date) || String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).slice(0, 400)
    .map(f => ({ date: f.date, clientId: f.clientId, clientName: f.clientName, trainerId: f.trainerId, trainerName: f.trainerName, score: +f.score, comment: f.comment || '' }));
  return { from, to, total: list.length, avg: all, trainers, rows, low: list.filter(f => +f.score <= 3).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 20) };
}

// ---------------------------------------------------------------------------
// Оценки учеников тренером: по критериям 1–5, общая — среднее по выставленным критериям
// ---------------------------------------------------------------------------
function gradeCrit_() { return listOf_(clubSettings_().grade_crit).slice(0, 12); }
function gradeParse_(g) { let sc = {}; try { sc = JSON.parse(g.scores || '{}') || {}; } catch (e) { sc = {}; } return Object.assign({}, g, { scores: sc, total: +g.total || 0 }); }
function gradeAvg_(list, crit) {
  const by = {}; crit.forEach(c => { const v = list.map(g => +g.scores[c]).filter(x => x > 0); by[c] = v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length * 10) / 10 : 0; });
  const t = list.map(g => g.total).filter(x => x > 0);
  return { total: t.length ? Math.round(t.reduce((a, b) => a + b, 0) / t.length * 10) / 10 : 0, by, n: list.length };
}
/** Оценки ученика (clientId) или выставленные тренером (trainerId) + оценки занятий от учеников. */
function gradesOf_(p) {
  const crit = gradeCrit_();
  const list = tbl_('grades').rows.filter(g => p.clientId ? g.clientId === p.clientId : g.trainerId === p.trainerId).map(gradeParse_)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.createdAt).localeCompare(String(a.createdAt)));
  const crAll = crit.concat([].concat(...list.map(g => Object.keys(g.scores))).filter((c, i, a) => crit.indexOf(c) < 0 && a.indexOf(c) === i));
  const fb = tbl_('feedback').rows.filter(f => +f.score && (p.clientId ? f.clientId === p.clientId : f.trainerId === p.trainerId))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const fbAvg = fb.length ? Math.round(fb.reduce((a, f) => a + +f.score, 0) / fb.length * 10) / 10 : 0;
  return { crit, list: list.slice(0, 200), avg: gradeAvg_(list, crAll), recent: gradeAvg_(list.slice(0, 5), crAll),
    fb: { avg: fbAvg, n: fb.length, list: fb.slice(0, 100).map(f => ({ date: f.date, score: +f.score, comment: f.comment || '', trainerName: f.trainerName, clientName: f.clientName, clientId: f.clientId })) } };
}
function gradesApi_(user, p) {
  if (user.role === 'client') return gradesOf_({ clientId: user.clientId });
  if (p.trainerId) {
    if (user.role === 'trainer' && p.trainerId !== user.trainerId) throw new Error('Нет доступа');
    return gradesOf_({ trainerId: p.trainerId });
  }
  if (!canSeeClient_(user, p.clientId)) throw new Error('Нет доступа к ученику');
  return gradesOf_({ clientId: p.clientId });
}
function saveGrade_(user, p) {
  const old = p.id ? must_('grades', p.id, 'Оценка') : null;
  if (old && user.role === 'trainer' && old.trainerId !== user.trainerId) throw new Error('Можно менять только свои оценки');
  const lesson = p.lessonId ? find_('lessons', p.lessonId) : null;
  const cid = (old && old.clientId) || (lesson && lesson.clientId) || p.clientId;
  const c = must_('clients', cid, 'Ученик');
  let tid = user.role === 'trainer' ? user.trainerId : (p.trainerId || (old && old.trainerId) || (lesson && lesson.trainerId));
  if (!tid) throw new Error('Выберите тренера');
  must_('trainers', tid, 'Тренер');
  if (user.role === 'trainer' && !canSeeClient_(user, cid)) throw new Error('Это не ваш ученик');
  if (user.role === 'trainer' && lesson && lesson.trainerId !== user.trainerId) throw new Error('Это занятие другого тренера');
  const sc = {}; const src = p.scores || {};
  Object.keys(src).forEach(k => { const v = Math.round(+src[k]); if (v >= 1 && v <= 5) sc[String(k).slice(0, 60)] = v; });
  const vals = Object.keys(sc).map(k => sc[k]);
  if (!vals.length) throw new Error('Поставьте оценку хотя бы по одному пункту');
  const total = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length * 10) / 10;
  const d = { date: isDate_(p.date) ? p.date : (lesson ? lesson.date : today_()), clientId: cid, clientName: c.name, trainerId: tid, trainerName: nameOf_('trainers', tid),
    lessonId: lesson ? lesson.id : (old ? old.lessonId : ''), scores: JSON.stringify(sc), total, comment: String(p.comment || '').slice(0, 1000) };
  const dup = !old && lesson && tbl_('grades').rows.find(g => g.lessonId === lesson.id && g.trainerId === tid);
  let id;
  if (old || dup) { id = (old || dup).id; update_('grades', id, d); }
  else { d.createdBy = user.name; id = insert_('grades', d); }
  if (!old && !dup && p.notify !== false && isOn_(clubSettings_().bot_grade)) {
    try {
      const txt = '📝 Тренер <b>' + tgEsc_(d.trainerName) + '</b> оценил(а) ваше занятие ' + tgEsc_(ruDate_(d.date)) + ': <b>' + String(total).replace('.', ',') + ' из 5</b>\n'
        + Object.keys(sc).map(k => '• ' + tgEsc_(k) + ': ' + '★'.repeat(sc[k]) + '☆'.repeat(5 - sc[k])).join('\n') + (d.comment ? '\n\n💬 ' + tgEsc_(d.comment) : '');
      tgNotify_('client', cid, txt, null, null, null, true);
    } catch (e) { /* без бота */ }
  }
  return id;
}
function deleteGrade_(user, p) {
  const g = must_('grades', p.id, 'Оценка');
  if (user.role === 'trainer' && g.trainerId !== user.trainerId) throw new Error('Можно удалять только свои оценки');
  del_('grades', g.id);
  return true;
}
function saveGradeCrit_(user, p) {
  const list = String(p.crit || '').split(/[,\n]/).map(x => x.trim()).filter(Boolean).slice(0, 12);
  if (!list.length) throw new Error('Нужен хотя бы один критерий');
  setSetting_('grade_crit', list.join(', '));
  if ('bot_grade' in p) setSetting_('bot_grade', p.bot_grade ? 'true' : 'false');
  return gradeCrit_();
}
/** Сводка оценок учеников по тренерам за период (для «Оценки»). */
function gradesSummary_(p) {
  const to = isDate_(p && p.to) ? p.to : today_(), from = isDate_(p && p.from) ? p.from : addDays_(to, -90);
  const crit = gradeCrit_();
  const list = tbl_('grades').rows.filter(g => g.date >= from && g.date <= to).map(gradeParse_);
  const by = {};
  list.forEach(g => { (by[g.trainerId] = by[g.trainerId] || { id: g.trainerId, name: g.trainerName, list: [] }).list.push(g); });
  const trainers = Object.keys(by).map(k => Object.assign({ id: k, name: by[k].name }, gradeAvg_(by[k].list, crit))).sort((a, b) => b.n - a.n);
  const cl = {};
  list.forEach(g => { (cl[g.clientId] = cl[g.clientId] || { id: g.clientId, name: g.clientName, list: [] }).list.push(g); });
  const clients = Object.keys(cl).map(k => Object.assign({ id: k, name: cl[k].name }, gradeAvg_(cl[k].list, crit))).sort((a, b) => b.total - a.total || b.n - a.n);
  return { crit, from, to, all: gradeAvg_(list, crit), trainers, clients, botGrade: isOn_(clubSettings_().bot_grade) };
}

// ---------------------------------------------------------------------------
// Презентация клуба: статистика за период (можно по одной компании)
// ---------------------------------------------------------------------------
function presentData_(user, p) {
  p = p || {};
  const to = isDate_(p.to) ? p.to : today_(), from = isDate_(p.from) ? p.from : addDays_(to, -365);
  const comp = String(p.company || '').trim();
  const CL = {}; tbl_('clients').rows.forEach(c => { CL[c.id] = c; });
  const inComp = cid => !comp || (CL[cid] && companyOf_(CL[cid]) === comp);
  const r1 = x => Math.round(x * 10) / 10;
  const lessons = tbl_('lessons').rows.filter(l => l.date >= from && l.date <= to && inComp(l.clientId));
  const months = {}, trainers = {}, companies = {}, types = {}, people = {};
  lessons.forEach(l => {
    const m = months[l.date.slice(0, 7)] || (months[l.date.slice(0, 7)] = { m: l.date.slice(0, 7), ind: 0, grp: 0, n: 0, people: {} });
    if (l.eventId) m.grp += +l.hours || 0; else m.ind += +l.hours || 0;
    m.n++; m.people[l.clientId] = 1; people[l.clientId] = 1;
    const t = trainers[l.trainerId] || (trainers[l.trainerId] = { name: l.trainerName, hours: 0, people: {} });
    t.hours += +l.hours || 0; t.people[l.clientId] = 1;
    const cn = CL[l.clientId] ? companyOf_(CL[l.clientId]) || 'Частные ученики' : 'Частные ученики';
    const co = companies[cn] || (companies[cn] = { name: cn, hours: 0, people: {} });
    co.hours += +l.hours || 0; co.people[l.clientId] = 1;
    const ty = typeOf_(l.eventId ? 'group' : (l.type || 'ind'));
    const tn = l.eventId ? 'Групповые' : (ty.name || 'Индивидуальные');
    types[tn] = (types[tn] || 0) + (+l.hours || 0);
  });
  const hours = lessons.reduce((a, l) => a + (+l.hours || 0), 0);
  const evs = tbl_('events').rows.filter(e => e.date >= from && e.date <= to && (!comp || ids_(e.clientIds).some(inComp)));
  const evByType = {};
  evs.forEach(e => { const t = typeOf_(e.type); const k = t.name || e.type; (evByType[k] = evByType[k] || { name: k, kind: t.kind, color: t.color, n: 0, people: 0 }); evByType[k].n++; evByType[k].people += ids_(e.clientIds).filter(inComp).length; });
  const regs = tbl_('regs').rows.filter(r => r.status !== 'cancelled' && inComp(r.clientId));
  const fests = tbl_('fests').rows.filter(f => f.date >= from && f.date <= to).map(f => {
    const rr = regs.filter(r => r.festId === f.id);
    return { title: f.title, kind: FEST_KINDS[f.kind] || f.kind || '', date: f.date, place: f.place || '', n: rr.length,
      results: rr.filter(r => r.result).map(r => ({ name: r.clientName, partner: r.partnerName || '', result: r.result, points: +r.points || 0 })).slice(0, 8) };
  }).filter(f => !comp || f.n).sort((a, b) => a.date.localeCompare(b.date));
  const SL = {}; tbl_('slots').rows.forEach(s => { SL[s.id] = s; });
  const bks = tbl_('bookings').rows.filter(b => SL[b.slotId] && SL[b.slotId].date >= from && SL[b.slotId].date <= to && inComp(b.clientId));
  const bk = { total: bks.length, attended: bks.filter(b => b.status === 'attended').length, missed: bks.filter(b => b.status === 'missed').length,
    cancelled: bks.filter(b => b.status === 'cancelled' || b.status === 'declined').length };
  const fb = tbl_('feedback').rows.filter(f => f.date >= from && f.date <= to && +f.score && inComp(f.clientId));
  const crit = gradeCrit_();
  const gr = tbl_('grades').rows.filter(g => g.date >= from && g.date <= to && inComp(g.clientId)).map(gradeParse_);
  const aw = {}; tbl_('awards').rows.filter(a => a.date >= from && a.date <= to && inComp(a.clientId)).forEach(a => { (aw[a.clientId] = aw[a.clientId] || { name: a.clientName, points: 0, company: CL[a.clientId] ? companyOf_(CL[a.clientId]) : '' }).points += +a.points || 0; });
  const S = settings_();
  const trAct = tbl_('trainers').rows.filter(t => t.active);
  let halls = [];
  try { halls = hallsList_().filter(h => h.active).map(h => ({ name: h.name, area: h.area, capacity: h.capacity })); } catch (e) { halls = []; }
  const allLess = tbl_('lessons').rows;
  const since = allLess.reduce((a, l) => (l.date && (!a || l.date < a) ? l.date : a), '');
  const clAct = tbl_('clients').rows.filter(c => c.active && inComp(c.id));
  // залы: загрузка за период (расписание + аренда), рабочее окно 9:00–22:00
  const days = Math.max(1, Math.round((new Date(to + 'T12:00:00Z') - new Date(from + 'T12:00:00Z')) / 864e5) + 1);
  let hallsAll = []; try { hallsAll = hallsList_().filter(h => h.active); } catch (e) { hallsAll = []; }
  const HL = {}; hallsAll.forEach(h => { HL[h.name] = { name: h.name, full: h.full || '', address: h.address || '', area: h.area, capacity: h.capacity, floor: h.floor, features: h.features || '', descr: String(h.descr || '').slice(0, 260), price: h.price, parallel: h.parallel || 1, hours: 0, n: 0, rent: 0, wd: [0, 0, 0, 0, 0, 0, 0] }; });
  const wdOf = d => (new Date(d + 'T12:00:00Z').getUTCDay() + 6) % 7;
  const heat = []; for (let i = 0; i < 7; i++) heat.push(new Array(15).fill(0));
  const slotsP = tbl_('slots').rows.filter(x => x.date >= from && x.date <= to && x.status !== 'cancelled');
  slotsP.forEach(x => {
    const hr = +x.hours || 1, h = HL[x.hall];
    if (h) { h.hours += hr; h.n++; h.wd[wdOf(x.date)] += hr; }
    const m = String(x.time || '').match(/^(\d{1,2})/); if (m) { const k = +m[1] - 8; if (k >= 0 && k < 15) heat[wdOf(x.date)][k] += 1; }
  });
  tbl_('rent').rows.forEach(r => {
    const h = HL[r.hall]; if (!h) return;
    const end = isDate_(r.endDate) && r.endDate > r.date ? r.endDate : r.date;
    for (let d = r.date < from ? from : r.date; d <= end && d <= to; d = addDays_(d, 1)) { const hr = r.unit === 'day' && !(+r.hours) ? 13 : (+r.hours || 1); h.hours += hr; h.rent += hr; h.n++; h.wd[wdOf(d)] += hr; }
  });
  const WD = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
  const hallsLoad = Object.keys(HL).map(k => HL[k]).map(h => Object.assign(h, { hours: r1(h.hours), rent: r1(h.rent), load: Math.min(100, Math.round(h.hours / (13 * days * h.parallel) * 100)), busy: h.hours ? WD[h.wd.indexOf(Math.max.apply(null, h.wd))] : '' }));
  // ученики: новые, постоянные, частота
  const visits = {}; lessons.forEach(l => { visits[l.clientId] = (visits[l.clientId] || 0) + 1; });
  const vArr = Object.keys(visits).map(k => visits[k]);
  const monthsBy = {}; lessons.forEach(l => { (monthsBy[l.clientId] = monthsBy[l.clientId] || {})[l.date.slice(0, 7)] = 1; });
  const newCl = tbl_('clients').rows.filter(c => inComp(c.id) && String(c.createdAt || '').slice(0, 10) >= from && String(c.createdAt || '').slice(0, 10) <= to).length;
  const subsP = tbl_('subs').rows.filter(x => inComp(x.clientId) && (isDate_(x.startDate) ? x.startDate : String(x.createdAt).slice(0, 10)) >= from && (isDate_(x.startDate) ? x.startDate : String(x.createdAt).slice(0, 10)) <= to);
  const students = { fresh: newCl, regular: vArr.filter(v => v >= 4).length, avg: vArr.length ? r1(vArr.reduce((a, b) => a + b, 0) / vArr.length) : 0,
    multiMonth: Object.keys(monthsBy).filter(k => Object.keys(monthsBy[k]).length >= 2).length, subs: subsP.length, subHours: r1(subsP.reduce((a, x) => a + (+x.hours || 0), 0)),
    money: Math.round(subsP.reduce((a, x) => a + (+x.price || 0), 0)), slots: slotsP.length, hallHours: r1(hallsLoad.reduce((a, h) => a + h.hours, 0)) };
  return {
    halls: hallsLoad, heat, students, days,
    from, to, company: comp,
    club: { name: clubName_(), city: S.city || '', director: S.director || '', since, site: 'ano.dance',
      trainers: trAct.map(t => ({ name: t.name, programs: String(t.programs || t.spec || '') })), halls,
      clients: clAct.length, companies: Object.keys(clAct.reduce((a, c) => { const k = companyOf_(c); if (k) a[k] = 1; return a; }, {})).length,
      programs: tbl_('dict').rows.filter(d => d.list === 'program' && d.active !== false).sort((a, b) => (+a.order || 99) - (+b.order || 99)).map(d => d.name) },
    totals: { hours: r1(hours), lessons: lessons.length, people: Object.keys(people).length, events: evs.length, fests: fests.length, trainers: Object.keys(trainers).length },
    months: Object.keys(months).sort().map(k => ({ m: k, ind: r1(months[k].ind), grp: r1(months[k].grp), n: months[k].n, people: Object.keys(months[k].people).length })),
    types: Object.keys(types).map(k => ({ name: k, hours: r1(types[k]) })).sort((a, b) => b.hours - a.hours),
    trainers: Object.keys(trainers).map(k => ({ id: k, name: trainers[k].name, hours: r1(trainers[k].hours), people: Object.keys(trainers[k].people).length })).sort((a, b) => b.hours - a.hours),
    companies: comp ? [] : Object.keys(companies).map(k => ({ name: k, hours: r1(companies[k].hours), people: Object.keys(companies[k].people).length })).sort((a, b) => b.hours - a.hours),
    events: Object.keys(evByType).map(k => evByType[k]).sort((a, b) => b.n - a.n), fests, bookings: bk,
    rating: { avg: fb.length ? r1(fb.reduce((a, f) => a + +f.score, 0) / fb.length) : 0, n: fb.length },
    grades: Object.assign({ crit }, gradeAvg_(gr, crit)),
    league: Object.keys(aw).map(k => aw[k]).sort((a, b) => b.points - a.points).slice(0, 10),
  };
}

// ---------------------------------------------------------------------------
// Открытки: отправка картинки в Telegram ученику или участникам мероприятия
// ---------------------------------------------------------------------------
function tgPhoto_(chatId, blob, caption) {
  if (_tgQueue) { _tgQueue.push(['p', chatId, blob, caption]); return true; } // уйдёт после releaseLock
  const token = tgToken_();
  if (!token) throw new Error('Бот не подключён');
  const r = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/sendPhoto', { method: 'post', muteHttpExceptions: true,
    payload: { chat_id: String(chatId), caption: String(caption || '').slice(0, 1000), parse_mode: 'HTML', photo: blob } });
  const j = parseJson_(r.getContentText(), {}) || {};
  return !!j.ok;
}
function sendCard_(user, p) {
  if (!clubCanTg_()) throw new Error('Сначала подключите Telegram-бота');
  const m = String(p.png || '').match(/^data:image\/(png|jpeg);base64,(.+)$/);
  if (!m) throw new Error('Нет картинки');
  const blob = Utilities.newBlob(Utilities.base64Decode(m[2]), 'image/' + m[1], 'card.' + (m[1] === 'png' ? 'png' : 'jpg'));
  let cids = [];
  if (p.to === 'client') cids = [must_('clients', p.clientId, 'Ученик').id];
  else if (p.to === 'fest') { must_('fests', p.festId, 'Мероприятие'); cids = tbl_('regs').rows.filter(r => r.festId === p.festId && r.status !== 'cancelled').map(r => r.clientId); }
  else if (p.to === 'clients') cids = [].concat(p.clientIds || []);
  else throw new Error('Кому отправить?');
  cids = cids.filter((c, i, a) => c && a.indexOf(c) === i).slice(0, 300);
  let n = 0, miss = 0; const seen = {};
  cids.forEach(cid => {
    const chats = tgChats_('client', cid, true);
    if (!chats.length) { miss++; return; }
    chats.forEach(r => { if (seen[r.chatId]) return; seen[r.chatId] = 1; if (tgPhoto_(r.chatId, blob, tgEsc_(p.caption || ''))) n++; });
  });
  return { sent: n, noBot: miss, total: cids.length };
}

// ---------------------------------------------------------------------------
// Журнал работы сотрудников (только администратор): действия и сеансы в системе
// ---------------------------------------------------------------------------
let _auditWho = null; // кто решает заявку (приложение / Telegram) — для журнала
const AUDIT_ROLES = ['admin', 'manager', 'trainer'];
const AUDIT_SKIP = ['devSeen', 'devSettings', 'markSeen', 'saveHome', 'logError', 'decideBooking', 'avatarSet', 'avatarDel', 'clubTickNow', 'botRunNow'];
const PRESENCE_BG = ['pendingInfo', 'apkInfo', 'markSeen', 'ping', 'brandFont', 'logError', 'avatarsLoad', 'avatarGet', 'getMessages'];
const PRESENCE_GAP = 20 * 60 * 1000;
// [раздел, «что сделал», таблица для поиска объекта по id]
const AUDIT_LABEL = {
  devCreate: ['settings', 'Создал запрос на доработку'], devReply: ['settings', 'Ответил по доработке'],
  logout: ['auth', 'Вышел из приложения'], changePassword: ['auth', 'Сменил пароль'],
  saveTrainer: ['people', 'Сохранил тренера', 'trainers'], saveClient: ['people', 'Сохранил ученика', 'clients'], savePartner: ['people', 'Сохранил партнёра', 'partners'],
  deleteTrainer: ['people', 'Удалил тренера', 'trainers'], deleteClient: ['people', 'Удалил ученика', 'clients'], deletePartner: ['people', 'Удалил партнёра', 'partners'], archive: ['people', 'Архив / восстановление'],
  saveSub: ['subs', 'Сохранил абонемент', 'subs'], deleteSub: ['subs', 'Удалил абонемент', 'subs'], savePay: ['subs', 'Записал оплату'], renewRemind: ['subs', 'Напомнил о продлении'],
  saveRent: ['money', 'Сохранил аренду', 'rent'], deleteRent: ['money', 'Удалил аренду', 'rent'], saveExpense: ['money', 'Внёс расход', 'expenses'], deleteExpense: ['money', 'Удалил расход', 'expenses'],
  assignContract: ['docs', 'Присвоил договор'], makeAct: ['docs', 'Сформировал акт'], deleteAct: ['docs', 'Удалил акт'], editAct: ['docs', 'Изменил акт'],
  saveContract: ['docs', 'Сохранил договор'], deleteContract: ['docs', 'Удалил договор'], uploadContractFile: ['docs', 'Загрузил файл договора'], removeContractFile: ['docs', 'Удалил файл договора'],
  saveLesson: ['lessons', 'Отметил занятие', 'lessons'], deleteLesson: ['lessons', 'Удалил занятие', 'lessons'], saveEvent: ['lessons', 'Отметил групповое / событие', 'events'], deleteEvent: ['lessons', 'Удалил групповое / событие', 'events'],
  saveGroup: ['lessons', 'Сохранил группу', 'groups'], deleteGroup: ['lessons', 'Удалил группу', 'groups'],
  saveSlot: ['sched', 'Сохранил занятие в расписании', 'slots'], cancelSlot: ['sched', 'Отменил занятие в расписании', 'slots'], completeSlot: ['sched', 'Провёл занятие по записи', 'slots'],
  book: ['book', 'Записал ученика'], cancelBooking: ['book', 'Отменил запись', 'bookings'], bookingSettings: ['settings', 'Изменил настройки записи'], joinWait: ['book', 'Записал в лист ожидания'],
  saveAvail: ['sched', 'Отметил свободное время'], deleteAvail: ['sched', 'Удалил свободное время'], requestInd: ['book', 'Заявка на индивидуальное'], substitute: ['sched', 'Замена / отмена занятий тренера'],
  postMessage: ['comm', 'Написал сообщение'], deleteMessage: ['comm', 'Удалил сообщение'], saveNews: ['comm', 'Опубликовал объявление'], lostCall: ['comm', 'Позвал ученика вернуться', 'clients'],
  sendCard: ['comm', 'Отправил открытку'], festInvite: ['comm', 'Разослал приглашения', 'fests'],
  saveUser: ['access', 'Сохранил пользователя / доступ'], deleteUser: ['access', 'Удалил пользователя'], saveSettings: ['settings', 'Изменил настройки'], saveDict: ['settings', 'Изменил справочник'], deleteDict: ['settings', 'Удалил из справочника'],
  backupNow: ['settings', 'Сделал резервную копию'], saveBackup: ['settings', 'Настроил резервные копии'], clubBotSave: ['settings', 'Настройки бота'], botSave: ['settings', 'Подключил бота'], botHook: ['settings', 'Режим бота'], botDisconnect: ['settings', 'Отключил бота'],
  tgLink: ['comm', 'Подключил к Telegram'], tgSetNotify: ['comm', 'Уведомления Telegram'], tgUnlink: ['comm', 'Отключил Telegram'], tgAssign: ['comm', 'Привязал Telegram'], tgReject: ['comm', 'Отклонил Telegram'],
  saveFest: ['fests', 'Сохранил мероприятие', 'fests'], deleteFest: ['fests', 'Удалил мероприятие', 'fests'], saveReg: ['fests', 'Записал участника', 'regs'], deleteReg: ['fests', 'Удалил участника', 'regs'], festResults: ['fests', 'Внёс итоги мероприятия', 'fests'],
  saveGrade: ['grades', 'Оценил ученика', 'grades'], deleteGrade: ['grades', 'Удалил оценку', 'grades'], saveGradeCrit: ['settings', 'Изменил критерии оценки'],
  shareCreate: ['access', 'Создал ссылку для HR'], shareOff: ['access', 'Отключил ссылку для HR'],
  mediaAdd: ['media', 'Добавил фото / видео'], mediaSave: ['media', 'Изменил фото / видео'], mediaDel: ['media', 'Удалил фото / видео'],
  hallSave: ['halls', 'Сохранил зал'], hallDel: ['halls', 'Удалил зал'], hallsImport: ['halls', 'Загрузил залы с сайта'], hallThumb: ['halls', 'Фото зала'], hallPhotoAdd: ['halls', 'Добавил фото зала'], hallPhotoDel: ['halls', 'Удалил фото зала'], hallPhotoMain: ['halls', 'Главное фото зала'],
  saveDancer: ['league', 'Паспорт танцора'], saveProgress: ['league', 'Прогресс ученика'], deleteProgress: ['league', 'Удалил запись прогресса'], saveDiary: ['league', 'Дневник'], deleteDiary: ['league', 'Удалил запись дневника'],
  saveAward: ['league', 'Начислил баллы лиги'], deleteAward: ['league', 'Удалил баллы лиги'], saveLeague: ['league', 'Настройки лиги'],
};
const AUDIT_CATS = { auth: 'Вход и выход', people: 'Ученики и тренеры', subs: 'Абонементы и оплаты', money: 'Финансы и аренда', docs: 'Договоры и акты', lessons: 'Отметка занятий',
  sched: 'Расписание', book: 'Записи и заявки', comm: 'Сообщения и рассылки', access: 'Доступ', settings: 'Настройки', fests: 'Мероприятия', grades: 'Оценки', media: 'Фото и видео', halls: 'Залы', league: 'Лига и прогресс', other: 'Прочее' };

/** Дописать строки в лист без чтения всей таблицы (журнал бывает большим). Вызывать под блокировкой. */
function auditAppend_(key, objs) {
  if (!objs.length) return;
  const [name, cols] = TABLES[key];
  let sh = ss_().getSheetByName(name);
  if (!sh) { sh = ss_().insertSheet(name); sh.getRange(1, 1, 1, cols.length).setValues([cols.map(c => c[1])]); sh.setFrozenRows(1); }
  const lc = Math.max(sh.getLastColumn(), 1);
  const head = sh.getRange(1, 1, 1, lc).getValues()[0].map(String);
  const byTitle = {}; cols.forEach(c => { byTitle[c[1]] = c[0]; });
  const rows = objs.map(o => { o.id = o.id || newId_(10); return head.map(h => { const k = byTitle[h]; const v = k ? o[k] : ''; return v === undefined || v === null ? '' : (typeof v === 'number' ? v : String(v).slice(0, 1000)); }); });
  const last = sh.getLastRow();
  sh.getRange(last + 1, 1, rows.length, head.length).setValues(rows);
  if (last > 30000 && sh.deleteRows) sh.deleteRows(2, 5000);
}
function auditRows_(key, from, to) {
  const sh = ss_().getSheetByName(TABLES[key][0]);
  if (!sh || sh.getLastRow() < 2) return [];
  const v = sh.getDataRange().getValues(); const head = v[0].map(String);
  const byTitle = {}; TABLES[key][1].forEach(c => { byTitle[c[1]] = c; });
  const idx = head.map(h => byTitle[h]);
  const out = [];
  for (let i = 1; i < v.length; i++) {
    const o = {}; idx.forEach((c, j) => { if (c) o[c[0]] = norm_(v[i][j], c[2]); });
    const d = String(o.date || o.at || o.start || '').slice(0, 10);
    if ((!from || d >= from) && (!to || d <= to)) out.push(o);
  }
  return out;
}
function auditAdd_(o) {
  try { auditAppend_('audit', [Object.assign({ at: now_(), cat: 'other', via: 'приложение' }, o)]); } catch (e) { /* журнал не мешает работе */ }
}
function auditName_(key, id) {
  if (!key || !id) return '';
  const r = find_(key, id); if (!r) return '';
  if (key === 'lessons') return r.clientName + ', ' + ruDate_(r.date) + ', ' + r.hours + ' ч';
  if (key === 'subs') return r.clientName + ': ' + r.title;
  if (key === 'regs') return r.clientName;
  if (key === 'slots') return slotTitle_(r) + ', ' + ruDate_(r.date) + ' ' + (r.time || '');
  if (key === 'bookings') return r.clientName;
  if (key === 'grades') return r.clientName + ', ' + ruDate_(r.date);
  if (key === 'events') return r.title + ', ' + ruDate_(r.date);
  return r.name || r.title || r.clientName || '';
}
/** Записать в журнал успешное изменение через приложение (сотрудники). */
function auditApi_(user, action, p, res) {
  if (AUDIT_ROLES.indexOf(user.role) < 0 || AUDIT_SKIP.indexOf(action) >= 0) return;
  try {
    const L = AUDIT_LABEL[action] || ['other', action];
    const id = p.id || (typeof res === 'string' && res.length < 40 ? res : '');
    let target = auditName_(L[2], id) || p.name || p.title || '';
    const nm = (k, x) => x ? nameOf_(k, x) : '';
    if (!target && p.clientId) target = nm('clients', p.clientId);
    if (action === 'saveLesson' && p.clientId) target = nm('clients', p.clientId) + ', ' + ruDate_(p.date || today_()) + ', ' + (p.hours || 1) + ' ч';
    if (action === 'book') target = nm('clients', p.clientId) + (p.slotId ? ' → ' + auditName_('slots', p.slotId) : '');
    if (action === 'saveUser') target = (p.login || '') + (p.role ? ' (' + p.role + ')' : '');
    if (action === 'archive') target = nm(p.kind === 'trainer' ? 'trainers' : 'clients', p.id) + (p.active === false || p.active === 'false' ? ' → в архив' : ' → восстановлен');
    const det = [];
    if (p.trainerId && action !== 'saveTrainer') det.push('тренер ' + nm('trainers', p.trainerId));
    if (p.hours && action !== 'saveLesson') det.push(p.hours + ' ч');
    if (p.price) det.push('сумма ' + p.price);
    if (p.paid !== undefined && p.paid !== '' && action === 'saveSub') det.push('оплачено ' + p.paid);
    if (p.amount) det.push(p.amount + ' ₽');
    if (p.date && action !== 'saveLesson') det.push(ruDate_(String(p.date).slice(0, 10)));
    if (p.text && /Message|News/.test(action)) det.push('«' + String(p.text).slice(0, 120) + '»');
    if (p.id && /^save/.test(action)) det.unshift('изменение'); else if (/^save/.test(action)) det.unshift('новая запись');
    auditAdd_({ userId: user.id, userName: user.name || user.login, role: user.role, cat: L[0], action, title: L[1], target: String(target).slice(0, 200), details: det.join(' · ').slice(0, 400) });
  } catch (e) { /* журнал не мешает работе */ }
}
function auditLogin_(r, p) {
  try {
    const u = r && r.user; if (!u || AUDIT_ROLES.indexOf(u.role) < 0) return;
    withLock_(() => auditAdd_({ userId: u.id, userName: u.name || u.login, role: u.role, cat: 'auth', action: 'login', title: 'Вошёл в приложение', details: p.code ? 'по ссылке из Telegram' : 'по паролю', via: String(p.__dev || 'приложение').slice(0, 40) }));
  } catch (e) { /* не важно */ }
}

/** Сеансы: учёт времени в системе. Состояние открытого сеанса — в кэше, закрытый пишется в «Сеансы работы». */
function presence_(user, action, p, write) {
  if (AUDIT_ROLES.indexOf(user.role) < 0) return;
  try {
    const nav = [].concat(p.__nav || []).slice(0, 50); delete p.__nav;
    const dev = String(p.__dev || '').slice(0, 40); delete p.__dev;
    if (PRESENCE_BG.indexOf(action) >= 0 && !nav.length) return;
    const C = CacheService.getScriptCache(), k = 'pv_' + user.id, now = Date.now();
    let st = parseJson_(C.get(k), null);
    if (st && now - st.l > PRESENCE_GAP) { const old = st; st = null; withLock_(() => presenceClose_(old)); }
    if (!st) { st = { u: user.id, n: user.name || user.login, r: user.role, s: now, l: now, c: 0, w: 0, p: {}, d: dev }; presenceIdx_(user.id, true); }
    st.l = now; st.c++; if (write) st.w++; if (dev) st.d = dev;
    nav.forEach(x => { const pg = String(x || '').slice(0, 30); if (pg) st.p[pg] = (st.p[pg] || 0) + 1; });
    C.put(k, JSON.stringify(st), 21600);
  } catch (e) { /* учёт не мешает работе */ }
}
function presenceIdx_(uid, add) {
  const C = CacheService.getScriptCache(); const a = parseJson_(C.get('pv_idx'), []) || [];
  const i = a.indexOf(uid);
  if (add && i < 0) a.push(uid); if (!add && i >= 0) a.splice(i, 1);
  C.put('pv_idx', JSON.stringify(a), 21600);
  return a;
}
function presenceRow_(st) {
  const f = ms => Utilities.formatDate(new Date(ms), tz_(), 'yyyy-MM-dd HH:mm:ss');
  return { userId: st.u, userName: st.n, role: st.r, date: f(st.s).slice(0, 10), start: f(st.s), end: f(st.l), minutes: Math.max(1, Math.round((st.l - st.s) / 60000) + 1),
    calls: st.c, writes: st.w, pages: Object.keys(st.p).map(k => k + '×' + st.p[k]).join(', '), device: st.d || '' };
}
function presenceClose_(st) { auditAppend_('visits', [presenceRow_(st)]); }
/** Закрыть сеансы, где давно нет активности (из clubTick_ под блокировкой). */
function presenceSweep_() {
  const C = CacheService.getScriptCache(), now = Date.now();
  (parseJson_(C.get('pv_idx'), []) || []).slice().forEach(uid => {
    const st = parseJson_(C.get('pv_' + uid), null);
    if (!st) return presenceIdx_(uid, false);
    if (now - st.l > PRESENCE_GAP) { presenceClose_(st); C.remove('pv_' + uid); presenceIdx_(uid, false); }
  });
}
/** Отчёт для администратора. */
function auditLog_(user, p) {
  const to = isDate_(p.to) ? p.to : today_(), from = isDate_(p.from) ? p.from : addDays_(to, -6);
  const uid = String(p.userId || '');
  const C = CacheService.getScriptCache(), now = Date.now();
  let acts = auditRows_('audit', from, to), vis = auditRows_('visits', from, to);
  (parseJson_(C.get('pv_idx'), []) || []).forEach(u => { const st = parseJson_(C.get('pv_' + u), null); if (!st) return; const r = presenceRow_(st); r.open = now - st.l <= PRESENCE_GAP; if (r.date >= from && r.date <= to) vis.push(r); });
  if (uid) { acts = acts.filter(a => a.userId === uid); vis = vis.filter(v => v.userId === uid); }
  acts.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  vis.sort((a, b) => String(b.start).localeCompare(String(a.start)));
  const S = {};
  const P = id => S[id] || (S[id] = { id, name: '', role: '', minutes: 0, sessions: 0, days: {}, acts: 0, writes: 0, approved: 0, declined: 0, cats: {}, last: '' });
  vis.forEach(v => { const o = P(v.userId); o.name = o.name || v.userName; o.role = o.role || v.role; o.minutes += +v.minutes || 0; o.sessions++; o.days[v.date] = (o.days[v.date] || 0) + (+v.minutes || 0); if (String(v.end) > o.last) o.last = String(v.end); });
  acts.forEach(a => { const o = P(a.userId || a.userName); o.name = o.name || a.userName; o.role = o.role || a.role; if (a.action !== 'login' && a.action !== 'logout') o.acts++; o.cats[a.cat] = (o.cats[a.cat] || 0) + 1;
    if (a.action === 'bookApprove') o.approved++; if (a.action === 'bookDecline') o.declined++; if (String(a.at) > o.last) o.last = String(a.at); });
  const U = {}; tbl_('users').rows.forEach(u => { U[u.id] = u; });
  const users = tbl_('users').rows.filter(u => AUDIT_ROLES.indexOf(u.role) >= 0).map(u => ({ id: u.id, name: u.name || u.login, role: u.role, active: u.active }));
  const people = Object.keys(S).map(k => S[k]).map(o => Object.assign(o, { name: o.name || (U[o.id] && U[o.id].name) || o.id, days: Object.keys(o.days).sort().map(d => ({ d, m: o.days[d] })) }))
    .sort((a, b) => b.minutes - a.minutes || b.acts - a.acts);
  return { from, to, cats: AUDIT_CATS, users, people, actions: acts.slice(0, 1500), total: acts.length, visits: vis.slice(0, 500) };
}

// ---------------------------------------------------------------------------
// Календарь: всё, что происходит в клубе, за выбранный диапазон — расписание, отмеченные занятия,
// группы и события, мероприятия клуба и их репетиции, аренда, свободное время тренеров.
// ---------------------------------------------------------------------------
function calendarData_(user, p) {
  const from = isDate_(p.from) ? p.from : today_(), to0 = isDate_(p.to) ? p.to : addDays_(from, 6);
  const to = to0 > addDays_(from, 92) ? addDays_(from, 92) : to0;
  const inR = d => d && d >= from && d <= to;
  const tr = user.role === 'trainer' ? user.trainerId : '';
  const out = [];
  const TR = {}; tbl_('trainers').rows.forEach(t => { TR[t.id] = t.name; });
  const lessons = tbl_('lessons').rows.filter(l => inR(l.date));
  const events = tbl_('events').rows.filter(e => inR(e.date) && (!tr || ids_(e.trainerIds).indexOf(tr) >= 0));
  const done = {};
  lessons.filter(l => !l.eventId && (!tr || l.trainerId === tr)).forEach(l => {
    done[l.id] = 1;
    out.push({ k: 'lesson', id: l.id, date: l.date, time: l.time || '', hours: +l.hours || 0, type: l.type || 'ind', title: l.clientName || '', trainerIds: [l.trainerId], clientIds: [l.clientId],
      sub: l.subId ? '' : 'без абонемента', notes: l.notes || '' });
  });
  events.forEach(e => {
    done[e.id] = 1;
    out.push({ k: 'event', id: e.id, date: e.date, time: e.time || '', hours: +e.hours || 0, type: e.type, title: e.title || typeOf_(e.type).name, trainerIds: ids_(e.trainerIds), clientIds: ids_(e.clientIds),
      hall: e.location || '', notes: e.notes || '' });
  });
  const BK = {}; tbl_('bookings').rows.forEach(b => { if (b.status === 'booked' || b.status === 'pending' || b.status === 'attended') BK[b.slotId] = (BK[b.slotId] || 0) + 1; });
  tbl_('slots').rows.filter(x => inR(x.date) && (!tr || x.trainerId === tr)).forEach(x => {
    if (x.status === 'done' && x.resultId && done[x.resultId]) {
      const it = out.find(o => o.id === x.resultId); if (it) { it.hall = it.hall || x.hall || ''; it.slotId = x.id; }
      return;
    }
    out.push({ k: 'slot', id: x.id, date: x.date, time: x.time || '', hours: +x.hours || 0, type: x.type, title: x.title || typeOf_(x.type).name, trainerIds: [x.trainerId], hall: x.hall || '',
      status: x.status, booked: BK[x.id] || 0, capacity: +x.capacity || 0, notes: x.notes || '' });
  });
  const FR = {}; tbl_('regs').rows.forEach(r => { if (r.status !== 'cancelled') FR[r.festId] = (FR[r.festId] || 0) + 1; });
  tbl_('fests').rows.filter(f => f.status !== 'cancelled').forEach(f => {
    if (inR(f.date)) out.push({ k: 'fest', id: f.id, date: f.date, time: f.time || '', hours: 3, title: f.title, kind: FEST_KINDS[f.kind] || f.kind || '', hall: f.place || '', n: FR[f.id] || 0, capacity: +f.capacity || 0 });
    (parseJson_(f.plan, []) || []).forEach((r, i) => { if (inR(r.date)) out.push({ k: 'plan', id: f.id + ':' + i, festId: f.id, date: r.date, time: r.time || '', hours: 1.5, title: (r.title || 'Репетиция') + ' — ' + f.title }); });
  });
  if (!tr) tbl_('rent').rows.forEach(r => {
    const end = isDate_(r.endDate) && r.endDate > r.date ? r.endDate : r.date;
    for (let d = r.date < from ? from : r.date; d <= end && d <= to; d = addDays_(d, 1))
      out.push({ k: 'rent', id: r.id, date: d, time: r.unit === 'day' ? '' : (r.time || ''), hours: r.unit === 'day' ? 0 : (+r.hours || 1), title: 'Аренда: ' + (r.renter || ''), hall: r.hall || '', paid: !!r.paid, allDay: r.unit === 'day' });
  });
  tbl_('avail').rows.filter(w => inR(w.date) && (!tr || w.trainerId === tr)).forEach(w => {
    const a = hm_(w.from), b = hm_(w.to);
    out.push({ k: 'avail', id: w.id, date: w.date, time: w.from || '', hours: a >= 0 && b > a ? (b - a) / 60 : 1, title: 'Свободен: ' + (TR[w.trainerId] || w.trainerName || ''), trainerIds: [w.trainerId], hall: w.hall || '' });
  });
  out.forEach(o => { if (o.trainerIds) o.trainers = o.trainerIds.map(id => TR[id] || '').filter(Boolean).join(', '); });
  return { from, to, items: out.sort((a, b) => (a.date + (a.time || '99')).localeCompare(b.date + (b.time || '99'))) };
}
/** Отмеченное занятие или событие по id — для правки из календаря и истории (даже старше двух месяцев). */
function markedGet_(user, p) {
  const l = find_('lessons', p.id);
  if (l && !l.eventId) { if (user.role === 'trainer' && l.trainerId !== user.trainerId) throw new Error('Нет доступа'); return { k: 'lesson', row: l }; }
  const e = find_('events', l && l.eventId ? l.eventId : p.id);
  if (!e) throw new Error('Занятие не найдено — возможно, его удалили');
  if (user.role === 'trainer' && ids_(e.trainerIds).indexOf(user.trainerId) < 0) throw new Error('Нет доступа');
  return { k: 'event', row: e };
}

// ---------------------------------------------------------------------------
// «Доработки»: запросы администраторов разработчику (Claude).
// Хранятся в листе «Доработки»; если подключён закрытый репозиторий GitHub — каждый запрос становится задачей (issue),
// ответы разработчика приходят комментариями и видны здесь же. Токен GitHub хранится в свойствах скрипта и в таблицу не попадает.
// ---------------------------------------------------------------------------
const DEV_KIND = { feature: ['💡', 'Доработка', 'доработка'], bug: ['🐞', 'Ошибка', 'ошибка'], question: ['❓', 'Вопрос', 'вопрос'] };
const DEV_ST = { new: 'Новый', work: 'В работе', reply: 'Нужен ваш ответ', done: 'Готово', closed: 'Закрыт' };
function devProps_() { return PropertiesService.getScriptProperties(); }
function devRepo_() { return String(devProps_().getProperty('dev_repo') || '').trim(); }
function devToken_() { return String(devProps_().getProperty('dev_token') || '').trim(); }
function devGh_(method, path, body) {
  const t = devToken_(), repo = devRepo_();
  if (!t || !repo) return null;
  const r = UrlFetchApp.fetch('https://api.github.com/repos/' + repo + path, { method: method, muteHttpExceptions: true, contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + t, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }, payload: body ? JSON.stringify(body) : undefined });
  const code = r.getResponseCode();
  if (code < 200 || code > 299) throw new Error(code === 401 ? 'GitHub: токен неверный или истёк' : code === 403 ? 'GitHub: у токена нет прав на репозиторий (нужны Issues и Contents: чтение и запись)' : code === 404 ? 'GitHub: репозиторий не найден' : 'GitHub ответил ' + code);
  return parseJson_(r.getContentText(), {});
}
function devFolder_() { return mediaSub_('Доработки — скриншоты'); }
function devView_(r) {
  return { id: r.id, num: +r.num || 0, kind: r.kind, module: r.module, title: r.title, text: r.text, status: r.status || 'new', images: parseJson_(r.images, []) || [],
    thread: parseJson_(r.thread, []) || [], ghNum: +r.ghNum || 0, seen: +r.seen || 0, createdBy: r.createdBy, createdAt: r.createdAt, updatedAt: r.updatedAt };
}
/** Подтянуть ответы и статусы из GitHub (не чаще раза в 2 минуты). */
function devSync_(force) {
  if (!devToken_() || !devRepo_()) return;
  const c = cache_(); if (!force && c.get('dev_sync')) return; c.put('dev_sync', '1', 120);
  const rows = tbl_('devreq').rows.filter(r => +r.ghNum);
  if (!rows.length) return;
  const issues = devGh_('get', '/issues?state=all&per_page=100&sort=updated&direction=desc') || [];
  const IS = {}; issues.forEach(i => { IS[i.number] = i; });
  rows.forEach(r => {
    const i = IS[+r.ghNum]; if (!i) return;
    const th = parseJson_(r.thread, []) || [];
    const known = {}; th.forEach(m => { if (m.gid) known[m.gid] = 1; });
    let changed = false;
    if (i.comments > th.filter(m => m.gid).length) {
      (devGh_('get', '/issues/' + r.ghNum + '/comments?per_page=100') || []).forEach(cm => {
        if (known[cm.id]) return;
        const body = String(cm.body || '');
        if (body.indexOf('<!-- app -->') >= 0) { const mine = th.find(m => m.me && !m.gid && body.indexOf(String(m.text || '').slice(0, 40)) >= 0); if (mine) { mine.gid = cm.id; changed = true; } return; }
        th.push({ gid: cm.id, me: false, who: 'Разработчик', text: body.replace(/<!--[\s\S]*?-->/g, '').trim(), at: String(cm.created_at || '').replace('T', ' ').slice(0, 16) });
        changed = true;
      });
    }
    const labels = (i.labels || []).map(l => l.name);
    const st = i.state === 'closed' ? (r.status === 'closed' ? 'closed' : 'done') : labels.indexOf('нужен ответ') >= 0 ? 'reply' : labels.indexOf('в работе') >= 0 ? 'work' : 'new';
    if (changed || st !== r.status) update_('devreq', r.id, { thread: JSON.stringify(th), status: st, updatedAt: now_() });
  });
}
function devList_(user, p) {
  let err = '';
  try { devSync_(p && p.force); } catch (e) { err = e.message; }
  const list = tbl_('devreq').rows.map(devView_).sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));
  return { list, kinds: DEV_KIND, statuses: DEV_ST, gh: { on: !!(devToken_() && devRepo_()), repo: devRepo_() }, err };
}
function devImg_(user, p) {
  const f = DriveApp.getFileById(String(p.id));
  return 'data:' + f.getMimeType() + ';base64,' + Utilities.base64Encode(f.getBlob().getBytes());
}
function devSaveImgs_(imgs, num) {
  return [].concat(imgs || []).slice(0, 6).map((d, i) => {
    const m = String(d || '').match(/^data:(image\/(png|jpeg|webp));base64,(.+)$/); if (!m) return null;
    const bytes = Utilities.base64Decode(m[3]); if (bytes.length > 4 * 1024 * 1024) throw new Error('Скриншот больше 4 МБ');
    const f = devFolder_().createFile(Utilities.newBlob(bytes, m[1], 'запрос-' + num + '-' + (i + 1) + '.' + (m[2] === 'jpeg' ? 'jpg' : m[2])));
    return { id: f.getId(), b64: m[3], ext: m[2] === 'jpeg' ? 'jpg' : m[2] };
  }).filter(Boolean);
}
function devGhImgs_(saved, num) {
  return saved.map((x, i) => {
    try {
      const r = devGh_('put', '/contents/attachments/corpdance-' + num + '-' + Date.now() + '-' + i + '.' + x.ext, { message: 'Скриншот к запросу №' + num, content: x.b64 });
      return r && r.content ? r.content.html_url + '?raw=true' : '';
    } catch (e) { return ''; }
  }).filter(Boolean);
}
function devCreate_(user, p) {
  const kind = DEV_KIND[p.kind] ? p.kind : 'feature';
  const title = String(p.title || '').trim().slice(0, 150);
  const text = String(p.text || '').trim().slice(0, 8000);
  if (!title) throw new Error('Коротко опишите запрос в заголовке');
  const num = tbl_('devreq').rows.reduce((m, r) => Math.max(m, +r.num || 0), 0) + 1;
  const saved = devSaveImgs_(p.images, num);
  const row = { num, kind, module: String(p.module || '').slice(0, 80), title, text, status: 'new', images: JSON.stringify(saved.map(x => x.id)), thread: '[]', ghNum: '', seen: 0,
    createdBy: user.name || user.login, createdById: user.id, createdAt: now_(), updatedAt: now_() };
  const id = insert_('devreq', row);
  let gh = 0, warn = '';
  if (devToken_() && devRepo_()) {
    try {
      const links = devGhImgs_(saved, num);
      const K = DEV_KIND[kind];
      const body = '**Приложение:** Клуб корпоративных бальных танцев (corpdance.ru)\n**Тип:** ' + K[1] + '\n' + (row.module ? '**Раздел:** ' + row.module + '\n' : '') +
        '**Автор:** ' + row.createdBy + ', запрос №' + num + '\n**Версия приложения:** ' + APP_VER + '\n\n' + text + '\n' + (links.length ? '\n**Скриншоты:**\n' + links.map(l => '![скриншот](' + l + ')').join('\n') + '\n' : '') + '\n<!-- app -->';
      const r = devGh_('post', '/issues', { title: K[0] + ' ' + title, body, labels: ['corpdance', 'из приложения', K[2]] });
      gh = r && r.number ? r.number : 0;
      if (gh) update_('devreq', id, { ghNum: gh });
    } catch (e) { warn = e.message; }
  }
  return { id, num, gh, warn };
}
function devReply_(user, p) {
  const r = must_('devreq', p.id, 'Запрос');
  const text = String(p.text || '').trim().slice(0, 8000);
  const saved = devSaveImgs_(p.images, r.num);
  if (!text && !saved.length) throw new Error('Напишите ответ');
  const th = parseJson_(r.thread, []) || [];
  const msg = { me: true, who: user.name || user.login, text, at: now_().replace('T', ' ').slice(0, 16), images: saved.map(x => x.id) };
  th.push(msg);
  let st = r.status === 'done' || r.status === 'closed' ? 'new' : r.status === 'reply' ? 'new' : r.status;
  if (+r.ghNum && devToken_()) {
    try {
      const links = devGhImgs_(saved, r.num);
      const c = devGh_('post', '/issues/' + r.ghNum + '/comments', { body: (user.name || user.login) + ':\n\n' + text + links.map(l => '\n![скриншот](' + l + ')').join('') + '\n<!-- app -->' });
      if (c && c.id) msg.gid = c.id;
      if (r.status === 'done' || r.status === 'closed') devGh_('patch', '/issues/' + r.ghNum, { state: 'open' });
      try { devGh_('delete', '/issues/' + r.ghNum + '/labels/' + encodeURIComponent('нужен ответ')); } catch (e) { /* метки не было */ }
    } catch (e) { /* ответ сохранён в приложении */ }
  }
  update_('devreq', r.id, { thread: JSON.stringify(th), status: st, updatedAt: now_() });
  return true;
}
function devState_(user, p) {
  const r = must_('devreq', p.id, 'Запрос');
  const st = p.close ? 'closed' : 'new';
  if (+r.ghNum && devToken_()) { try { devGh_('patch', '/issues/' + r.ghNum, { state: p.close ? 'closed' : 'open' }); } catch (e) { /* не важно */ } }
  update_('devreq', r.id, { status: st, updatedAt: now_() });
  return true;
}
function devSeen_(user, p) {
  const r = must_('devreq', p.id, 'Запрос');
  const n = (parseJson_(r.thread, []) || []).filter(m => !m.me).length;
  if (+r.seen !== n) update_('devreq', r.id, { seen: n });
  return n;
}
function devSettings_(user, p) {
  const pr = devProps_();
  if (p.repo !== undefined) pr.setProperty('dev_repo', String(p.repo || '').trim().replace(/^https?:\/\/github\.com\//, '').replace(/\/+$/, ''));
  if (p.token) pr.setProperty('dev_token', String(p.token).trim());
  if (p.clearToken) pr.deleteProperty('dev_token');
  let ok = '';
  if (devToken_() && devRepo_()) {
    const r = devGh_('get', '');
    if (r && r.private === false) throw new Error('Репозиторий открытый — запросы со скриншотами увидят все. Сделайте его закрытым (Private)');
    ok = r && r.full_name ? r.full_name : '';
  }
  return { on: !!(devToken_() && devRepo_()), repo: devRepo_(), checked: ok };
}
/** Сколько ответов разработчика ещё не прочитано — для значка в меню. */
function devUnread_() {
  return tbl_('devreq').rows.reduce((n, r) => n + Math.max(0, (parseJson_(r.thread, []) || []).filter(m => !m.me).length - (+r.seen || 0)), 0);
}

// ---------------------------------------------------------------------------
// Доходы и расходы
// ---------------------------------------------------------------------------
function factCost_(f, T) {
  const t = T[f.tr];
  if (!t) return 0;
  return (typeOf_(f.type).mode === 'fixed' ? f.n : f.th) * rateOf_(t, f.type);
}
function finance_(p) {
  const td = today_();
  const from = isDate_(p && p.from) ? p.from : td.slice(0, 8) + '01', to = isDate_(p && p.to) ? p.to : td;
  const T = {}; tbl_('trainers').rows.forEach(t => { T[t.id] = t; });
  const Cl = {}; tbl_('clients').rows.forEach(c => { Cl[c.id] = c; });
  const comp = id => (Cl[id] && companyOf_(Cl[id])) || 'Без компании';
  const months = {};
  const M = d => { const k = String(d).slice(0, 7); return months[k] || (months[k] = { m: k, subs: 0, rent: 0, trainers: 0, expenses: 0 }); };
  const cats = {}, companies = {};
  const CO = name => companies[name] || (companies[name] = { name, income: 0, cost: 0, people: {} });
  let receivable = 0, unpaidRent = 0, ownHours = 0;
  tbl_('subs').rows.forEach(s => {
    const d = isDate_(s.startDate) ? s.startDate : String(s.createdAt).slice(0, 10);
    if (d < from || d > to) return;
    const paid = +s.paid || 0;
    M(d).subs += paid;
    receivable += Math.max(0, (+s.price || 0) - paid);
    const c = CO(comp(s.clientId)); c.income += paid; c.people[s.clientId] = 1;
  });
  tbl_('rent').rows.forEach(r => {
    if (r.date < from || r.date > to) return;
    if (r.paid) M(r.date).rent += +r.amount || 0; else unpaidRent += +r.amount || 0;
  });
  const facts = facts_(from, to);
  const part = {};
  facts.forEach(f => { if (f.ev && f.cl) (part[f.ev] = part[f.ev] || []).push(f.cl); });
  facts.filter(f => f.n > 0).forEach(f => {
    if (f.own) { ownHours += f.th; return; }
    const cost = factCost_(f, T);
    M(f.date).trainers += cost;
    if (!f.ev && f.cl) CO(comp(f.cl)).cost += cost;
    else if (f.ev && part[f.ev] && part[f.ev].length) part[f.ev].forEach(cid => { CO(comp(cid)).cost += cost / part[f.ev].length; });
  });
  tbl_('expenses').rows.forEach(e => {
    if (e.date < from || e.date > to) return;
    M(e.date).expenses += +e.amount || 0;
    cats[e.category || 'Прочее'] = (cats[e.category || 'Прочее'] || 0) + (+e.amount || 0);
  });
  const list = Object.keys(months).sort().map(k => {
    const o = months[k];
    ['subs', 'rent', 'trainers', 'expenses'].forEach(x => { o[x] = round2_(o[x]); });
    o.income = round2_(o.subs + o.rent); o.profit = round2_(o.income - o.trainers - o.expenses);
    return o;
  });
  const tot = { subs: 0, rent: 0, trainers: 0, expenses: 0, income: 0, profit: 0 };
  list.forEach(o => Object.keys(tot).forEach(k => { tot[k] = round2_(tot[k] + o[k]); }));
  return { from, to, months: list, total: tot, receivable: round2_(receivable), unpaidRent: round2_(unpaidRent), ownHours: round2_(ownHours),
    cats: Object.keys(cats).map(k => ({ name: k, amount: round2_(cats[k]) })).sort((a, b) => b.amount - a.amount),
    companies: Object.keys(companies).map(k => companies[k]).map(c => ({ name: c.name, income: round2_(c.income), cost: round2_(c.cost), margin: round2_(c.income - c.cost), people: Object.keys(c.people).length }))
      .sort((a, b) => b.income - a.income) };
}
function saveExpense_(user, p) {
  const d = { date: req_(isDate_(p.date) ? p.date : '', 'Укажите дату'), category: String(p.category || 'Прочее').slice(0, 80), amount: round2_(+p.amount || 0), note: String(p.note || '').slice(0, 300) };
  if (!(d.amount > 0)) throw new Error('Укажите сумму');
  if (p.id) { must_('expenses', p.id, 'Расход'); update_('expenses', p.id, d); return p.id; }
  d.createdBy = user.name;
  return insert_('expenses', d);
}

// ---------------------------------------------------------------------------
// Ссылка для HR компании — страница только для просмотра, без входа
// ---------------------------------------------------------------------------
function shareUrl_(token) { const b = appLink_(); return b + (b.indexOf('?') >= 0 ? '&' : '?') + 'hr=' + token; }
function shareCreate_(user, p) {
  const company = String(req_(p.company, 'Выберите компанию')).trim();
  const token = newId_(12) + newId_(12);
  insert_('shares', { token, company, active: true, createdBy: user.name, opens: 0 });
  return { url: shareUrl_(token) };
}
function shares_() { return tbl_('shares').rows.map(r => ({ id: r.id, company: r.company, active: r.active, createdAt: r.createdAt, createdBy: r.createdBy, lastOpen: r.lastOpen, opens: r.opens, url: shareUrl_(r.token) })); }
function hrEsc_(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
/** HTML страницы для HR. prm — параметры адреса: hr (ключ), p (период), from, to. */
function clubHrPage_(prm) {
  const sh = tbl_('shares').rows.find(r => r.token && r.token === String(prm.hr || '') && r.active);
  const club = hrEsc_(clubName_());
  const shell = (body) => '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + club + '</title><style>' +
    'body{font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1d2433;background:#f4f5f8;margin:0;padding:16px}main{max-width:980px;margin:0 auto}' +
    'h1{font-size:22px;margin:4px 0}h2{font-size:17px;margin:22px 0 8px}.card{background:#fff;border:1px solid #e3e6ec;border-radius:14px;padding:14px 16px;margin:10px 0}' +
    '.k{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}.k div{background:#fff;border:1px solid #e3e6ec;border-radius:12px;padding:12px}.k b{display:block;font-size:24px;color:#253559}.k span{font-size:13px;color:#6b7385}' +
    'table{width:100%;border-collapse:collapse;background:#fff;font-size:14px}th,td{padding:8px 10px;border-bottom:1px solid #eceef2;text-align:left;vertical-align:top}th{background:#f7f8fa;font-weight:600}td.n,th.n{text-align:right;white-space:nowrap}' +
    '.tw{overflow-x:auto;border:1px solid #e3e6ec;border-radius:12px}.chips a{display:inline-block;padding:6px 12px;margin:3px 4px 3px 0;border-radius:16px;border:1px solid #d5d9e2;color:#253559;text-decoration:none;font-size:14px;background:#fff}.chips a.on{background:#253559;color:#fff;border-color:#253559}' +
    '.muted{color:#6b7385;font-size:13px}button{padding:8px 14px;border-radius:10px;border:1px solid #253559;background:#253559;color:#fff;font-size:14px;cursor:pointer}@media print{.np{display:none}body{background:#fff}}' +
    '</style></head><body><main>' + body + '</main></body></html>';
  if (!sh) return shell('<div class="card"><h1>Ссылка недействительна</h1><p>Попросите клуб прислать новую ссылку на отчёт.</p></div>');
  const td = today_();
  const P = String(prm.p || 'm');
  const ranges = { m: [td.slice(0, 8) + '01', td], pm: [addDays_(td.slice(0, 8) + '01', -1).slice(0, 8) + '01', addDays_(td.slice(0, 8) + '01', -1)], q: [addDays_(td, -90), td], y: [td.slice(0, 4) + '-01-01', td] };
  const [from, to] = ranges[P] || ranges.m;
  try { withLock_(() => { const r = find_('shares', sh.id); if (r) update_('shares', r.id, { lastOpen: now_(), opens: (+r.opens || 0) + 1 }); }); } catch (e) { /* счётчик не важен */ }
  const r = hrReport_({ role: 'admin', name: 'HR' }, { company: sh.company, from, to });
  const t = r.total;
  const base = shareUrl_(sh.token);
  const chips = [['m', 'Этот месяц'], ['pm', 'Прошлый месяц'], ['q', '3 месяца'], ['y', 'С начала года']]
    .map(c => '<a target="_top" href="' + hrEsc_(base + '&p=' + c[0]) + '" class="' + (c[0] === P ? 'on' : '') + '">' + c[1] + '</a>').join('');
  return shell('<div class="muted">' + club + ' · корпоративная программа бальных танцев</div><h1>' + hrEsc_(sh.company) + '</h1>' +
    '<div class="muted">Период: ' + ruDate_(from) + ' — ' + ruDate_(to) + ' · данные на ' + ruDate_(td) + '</div>' +
    '<div class="chips np" style="margin:12px 0">' + chips + ' <button onclick="window.print()">Печать / PDF</button></div>' +
    '<div class="k"><div><b>' + t.activePeople + ' из ' + t.people + '</b><span>сотрудников занимались</span></div><div><b>' + num_(t.hours) + '</b><span>часов занятий</span></div>' +
    '<div><b>' + t.visits + '</b><span>посещений</span></div><div><b>' + t.events + '</b><span>турниров и событий</span></div>' +
    (r.league ? '<div><b>' + r.league.place + ' из ' + r.league.of + '</b><span>место в корпоративной лиге</span></div>' : '') + '</div>' +
    '<h2>Сотрудники</h2><div class="tw"><table><thead><tr><th>Сотрудник</th><th class="n">Часы</th><th class="n">Посещений</th><th>Последнее занятие</th><th>Турниры и события</th><th>Рост уровня</th></tr></thead><tbody>' +
    (r.rows.map(x => '<tr><td>' + hrEsc_(x.name) + '</td><td class="n">' + num_(x.hours) + '</td><td class="n">' + x.visits + '</td><td>' + (ruDate_(x.last) || '—') + '</td><td>' + (hrEsc_(x.events.join('; ')) || '—') + '</td><td>' + (hrEsc_(x.levels.join('; ')) || '—') + '</td></tr>').join('') || '<tr><td colspan="6">Нет данных</td></tr>') +
    '</tbody></table></div><p class="muted">Страница только для просмотра. Обновляется автоматически по данным клуба.</p>');
}

// ---------------------------------------------------------------------------
// Мероприятия клуба
// ---------------------------------------------------------------------------
function saveFest_(user, p) {
  const plan = [].concat(p.plan || []).filter(x => x && isDate_(x.date)).map(x => ({ date: x.date, time: String(x.time || ''), title: String(x.title || '').slice(0, 120) }))
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  const d = { title: String(req_(p.title, 'Укажите название')).slice(0, 150), kind: FEST_KINDS[p.kind] ? p.kind : 'other',
    date: req_(isDate_(p.date) ? p.date : '', 'Укажите дату'), time: p.time || '', place: String(p.place || '').slice(0, 150), about: String(p.about || '').slice(0, 2000),
    capacity: Math.max(0, parseInt(p.capacity, 10) || 0), open: !!p.open, plan: JSON.stringify(plan) };
  if (p.id) { must_('fests', p.id, 'Мероприятие'); update_('fests', p.id, d); return p.id; }
  d.status = 'active';
  return insert_('fests', d);
}
function deleteFest_(user, p) {
  const f = must_('fests', p.id, 'Мероприятие');
  del_('regs', tbl_('regs').rows.filter(g => g.festId === f.id).map(g => g.id));
  return del_('fests', f.id);
}
function festRegister_(festId, clientId, partnerName, note) {
  const f = must_('fests', festId, 'Мероприятие');
  const c = must_('clients', clientId, 'Ученик');
  if (f.status === 'done' || f.status === 'cancelled') throw new Error('Регистрация закрыта');
  const regs = tbl_('regs').rows.filter(g => g.festId === f.id);
  const ex = regs.find(g => g.clientId === clientId);
  if (ex && ex.status !== 'cancelled') throw new Error('Уже зарегистрирован');
  if (+f.capacity && regs.filter(g => g.status !== 'cancelled').length >= +f.capacity) throw new Error('Мест больше нет');
  const d = { festId: f.id, clientId, clientName: c.name, partnerName: String(partnerName || '').slice(0, 120), note: String(note || '').slice(0, 300), status: 'ok' };
  if (ex) { update_('regs', ex.id, d); return ex.id; }
  return insert_('regs', d);
}
/** Партнёр участника: тренер (обычно), другой ученик или просто имя. */
function regPartner_(p) {
  const kind = ['trainer', 'client'].indexOf(p.partnerKind) >= 0 ? p.partnerKind : (p.partnerName ? 'other' : '');
  if (kind === 'trainer' && p.partnerId) return { partnerKind: kind, partnerId: p.partnerId, partnerName: must_('trainers', p.partnerId, 'Тренер').name };
  if (kind === 'client' && p.partnerId) {
    if (p.partnerId === p.clientId) throw new Error('Партнёр не может совпадать с участником');
    return { partnerKind: kind, partnerId: p.partnerId, partnerName: must_('clients', p.partnerId, 'Ученик').name };
  }
  return { partnerKind: p.partnerName ? 'other' : '', partnerId: '', partnerName: String(p.partnerName || '').trim().slice(0, 120) };
}
function saveReg_(user, p) {
  const g = p.id ? must_('regs', p.id, 'Участник') : null;
  const part = regPartner_(Object.assign({}, p, { clientId: g ? g.clientId : p.clientId }));
  if (g) { update_('regs', g.id, Object.assign(part, { note: String(p.note || '').slice(0, 300) })); return g.id; }
  const id = festRegister_(req_(p.festId, 'Мероприятие?'), req_(p.clientId, 'Выберите ученика'), part.partnerName, p.note);
  update_('regs', id, part);
  return id;
}
function botFestsMsg_(clientId) {
  const td = today_();
  const list = tbl_('fests').rows.filter(f => f.date >= td && f.status === 'active' && f.open).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 8);
  if (!list.length) return { text: 'Ближайших мероприятий с открытой регистрацией пока нет. Мы сообщим, когда появятся!' };
  const regs = tbl_('regs').rows.filter(g => g.clientId === clientId && g.status !== 'cancelled');
  return { text: '🎉 <b>Мероприятия клуба</b>\n' + list.map(f => '• <b>' + tgEsc_(f.title) + '</b> — ' + ruDate_(f.date) + (f.time ? ' ' + f.time : '') + (f.place ? ', ' + tgEsc_(f.place) : '') + (f.about ? '\n  ' + tgEsc_(String(f.about).slice(0, 200)) : '')).join('\n'),
    markup: { inline_keyboard: list.map(f => { const g = regs.find(x => x.festId === f.id); return [g ? { text: '✅ Вы участвуете · отменить: ' + f.title, callback_data: 'fx:' + g.id } : { text: '🎉 Участвую: ' + f.title, callback_data: 'fr:' + f.id + ':' + clientId }]; }) } };
}
function festInvite_(user, p) {
  const f = must_('fests', p.festId, 'Мероприятие');
  const list = bcRecipients_({ kinds: ['client'], company: p.company || '', groupId: p.groupId || '' });
  if (p.dry) return { total: list.length };
  if (!clubCanTg_()) throw new Error('Сначала подключите Telegram-бота');
  if (!f.open) update_('fests', f.id, { open: true });
  const text = '🎉 <b>' + tgEsc_(f.title) + '</b>\n' + ruDate_(f.date) + (f.time ? ' в ' + f.time : '') + (f.place ? ', ' + tgEsc_(f.place) : '') + (f.about ? '\n\n' + tgEsc_(f.about) : '') + (p.text ? '\n\n' + tgEsc_(p.text) : '') + '\n\n— ' + tgEsc_(clubName_());
  let sent = 0;
  list.forEach((r, i) => { if (tgSend_(r.chatId, text, { inline_keyboard: [[{ text: '🎉 Участвую', callback_data: 'fr:' + f.id + ':' + r.refId }]] })) sent++; if (i % 25 === 24) Utilities.sleep(1000); });
  insert_('broadcasts', { author: user.name, category: 'Мероприятие', title: f.title, text: text.replace(/<[^>]+>/g, '').slice(0, 3500), audience: 'приглашение: ученики' + (p.company ? ', ' + p.company : ''), total: list.length, sent, failed: list.length - sent });
  return { total: list.length, sent };
}
function festResults_(user, p) {
  const f = must_('fests', p.festId, 'Мероприятие');
  let n = 0;
  const mark = 'Мероприятие «' + f.title + '»'; // по этому префиксу узнаём уже записанные итоги
  const sent = p.notify ? botSent_() : null;
  [].concat(p.rows || []).forEach(x => {
    const g = find_('regs', x.regId);
    if (!g || g.festId !== f.id || g.status === 'cancelled') return;
    const result = String(x.result || '').slice(0, 200), points = +x.points || 0;
    update_('regs', g.id, { result, points });
    const what = mark + (result ? ': ' + result : '');
    // повторный запуск «Итогов» не дублирует записи: найденное обновляем, новое добавляем
    if (p.toLeague && points) {
      const ex = tbl_('awards').rows.find(a => a.clientId === g.clientId && a.date === f.date && String(a.title || '').indexOf(mark) === 0);
      if (ex) update_('awards', ex.id, { points: points, title: what.slice(0, 200) });
      else insert_('awards', { date: f.date, clientId: g.clientId, clientName: g.clientName, title: what.slice(0, 200), points });
    }
    if (p.toPassport) {
      const full = what + (g.partnerName ? ' (в паре с ' + g.partnerName + ')' : '');
      const ex = tbl_('diary').rows.find(d => d.clientId === g.clientId && d.date === f.date && String(d.text || '').indexOf(mark) === 0);
      if (ex) update_('diary', ex.id, { text: full });
      else insert_('diary', { clientId: g.clientId, trainerId: '', trainerName: '', date: f.date, text: full, video: '', createdBy: user.name });
    }
    if (p.notify) tgNotify_('client', g.clientId, '🏆 Итоги «' + tgEsc_(f.title) + '»' + (result ? ': <b>' + tgEsc_(result) + '</b>' : '') + (points && p.toLeague ? '\n+' + num_(points) + ' баллов в корпоративную лигу' : '') + '\nСпасибо за участие!', null, 'fres:' + f.id + ':' + g.id, sent, false);
    n++;
  });
  if (sent) botSentSave_(sent);
  update_('fests', f.id, { status: 'done', results: String(p.summary || '').slice(0, 2000) });
  return n;
}

// ---------------------------------------------------------------------------
// Замена тренера
// ---------------------------------------------------------------------------
/** Отмеченное занятие (lessons) или событие (events) — передать другому тренеру. */
function reassignMarked_(id, fromId, t) {
  const l = find_('lessons', id);
  if (l && !l.eventId) { if (l.trainerId === t.id) return 0; update_('lessons', l.id, { trainerId: t.id, trainerName: t.name }); return 1; }
  const e = find_('events', l && l.eventId ? l.eventId : id);
  if (!e) return 0;
  let tids = ids_(e.trainerIds);
  if (tids.indexOf(t.id) >= 0 && (!fromId || tids.indexOf(fromId) < 0)) return 0;
  tids = (fromId && tids.indexOf(fromId) >= 0 ? tids.map(x => x === fromId ? t.id : x) : tids.length === 1 ? [t.id] : tids.concat([t.id])).filter((x, i, a) => a.indexOf(x) === i);
  update_('events', e.id, { trainerIds: tids.join(','), trainerNames: tids.map(x => nameOf_('trainers', x)).join(', ') });
  tbl_('lessons').rows.filter(x => x.eventId === e.id && (x.trainerId === fromId || tids.indexOf(x.trainerId) < 0)).forEach(x => update_('lessons', x.id, { trainerId: t.id, trainerName: t.name }));
  return 1;
}
function substitute_(user, p) {
  const sl = [].concat(p.slotIds || []).map(id => find_('slots', id)).filter(s => s && (s.status === 'open' || (s.status === 'done' && p.mode !== 'cancel')));
  if (!sl.length && !(p.markedIds || []).length && !p.groups) throw new Error('Выберите занятия');
  const reason = String(p.reason || '').trim();
  const bk = s => tbl_('bookings').rows.filter(b => b.slotId === s.id && bLive_(b));
  if (p.mode === 'cancel') {
    sl.forEach(s => {
      const bs = bk(s);
      update_('slots', s.id, { status: 'cancelled', notes: (s.notes ? s.notes + '; ' : '') + 'отменено' + (reason ? ': ' + reason : '') });
      bs.forEach(b => update_('bookings', b.id, { status: 'cancelled' }));
      if (p.notify) bs.forEach(b => tgNotify_('client', b.clientId, '⚠️ Занятие <b>' + tgEsc_(slotTitle_(s)) + '</b> ' + slotWhen_(s) + ' отменено' + (reason ? ': ' + tgEsc_(reason) : '') + '. Приносим извинения! Выберите другое время: «📅 Расписание».', null, null, null, false));
    });
    return sl.length;
  }
  const t = must_('trainers', req_(p.toTrainerId, 'Выберите, кто заменит'), 'Тренер');
  const fromId = p.fromTrainerId || (sl[0] && sl[0].trainerId) || '';
  let fixed = 0;
  // уже проведённые и отмеченные занятия: меняем тренера и в самом занятии / событии
  sl.filter(s => s.status === 'done').forEach(s => {
    const was = s.trainerId, wasN = s.trainerName;
    if (was !== t.id) update_('slots', s.id, { trainerId: t.id, trainerName: t.name, notes: (s.notes ? s.notes + '; ' : '') + 'замена: вместо ' + wasN });
    if (s.resultId) fixed += reassignMarked_(s.resultId, was, t);
  });
  [].concat(p.markedIds || []).forEach(id => { fixed += reassignMarked_(id, fromId, t); });
  if (p.groups && fromId) tbl_('groups').rows.filter(g => g.active !== false && ids_(g.trainerIds).indexOf(fromId) >= 0).forEach(g => {
    const tids = ids_(g.trainerIds).map(x => x === fromId ? t.id : x).filter((x, i, a) => a.indexOf(x) === i);
    update_('groups', g.id, { trainerIds: tids.join(','), trainerNames: tids.map(x => nameOf_('trainers', x)).join(', ') });
  });
  sl.filter(s => s.status === 'open').forEach(s => {
    if (s.trainerId === t.id) return;
    const was = s.trainerName;
    update_('slots', s.id, { trainerId: t.id, trainerName: t.name, notes: (s.notes ? s.notes + '; ' : '') + 'замена: вместо ' + was });
    if (p.notify) bk(s).forEach(b => tgNotify_('client', b.clientId, '🔄 Замена тренера: <b>' + tgEsc_(slotTitle_(s)) + '</b> ' + slotWhen_(s) + ' проведёт <b>' + tgEsc_(t.name) + '</b> вместо ' + tgEsc_(was) + (reason ? ' (' + tgEsc_(reason) + ')' : '') + '. Запись сохраняется.',
      { inline_keyboard: [[{ text: '✅ Приду', callback_data: 'ok:' + b.id }, { text: '❌ Отменить запись', callback_data: 'cx:' + b.id }]] }, null, null, false));
  });
  const open = sl.filter(s => s.status === 'open');
  if (p.notify && open.length) tgNotify_('trainer', t.id, '🔄 Вы заменяете коллегу:\n' + open.map(s => '• ' + slotWhen_(s) + ' — ' + tgEsc_(slotTitle_(s)) + ' (записано ' + bookedCount_(s.id) + ')').join('\n') + (reason ? '\nПричина: ' + tgEsc_(reason) : ''), null, null, null, false);
  return sl.length + fixed;
}

// ---------------------------------------------------------------------------
// Домашние задания, баллы лиги — уведомления
// ---------------------------------------------------------------------------
function clubHomework_(row) {
  try {
    const n = tgNotify_('client', row.clientId, '📚 <b>Домашнее задание</b>' + (row.trainerName ? ' от тренера ' + tgEsc_(row.trainerName) : '') + ' (' + ruDate_(row.date) + '):\n' + tgEsc_(row.text) + (row.video ? '\n▶ Видео: ' + row.video : ''), null, null, null, false);
    if (n) update_('diary', row.id, { sentAt: now_() });
    return n;
  } catch (e) { return 0; }
}
function clubAwardNotify_(clientId, title, points) {
  try { if (+points) tgNotify_('client', clientId, '🏆 Вам начислено <b>' + num_(points) + '</b> ' + 'баллов в корпоративную лигу: ' + tgEsc_(title) + '. Так держать!', null, null, null, true); } catch (e) { /* без бота */ }
}

// ---------------------------------------------------------------------------
// Медиа: отдельная папка на Google Диске и отдельная таблица
//   Папка «Медиа — <клуб>» рядом с основной таблицей:
//     «Аватары» — фото профиля (по файлу на человека),
//     «Фото и видео» — снимки и ролики с занятий, турниров и мероприятий (по подпапкам),
//     таблица «Медиа — <клуб>»: листы «Аватары» и «Галерея» (каталог файлов и ссылок).
//   В основной таблице медиа больше не хранится.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Календарь тренеров: свободное время, индивидуальные заявки в «окна», загрузка залов.
// В зале может одновременно идти несколько занятий — «Одновременно занятий» в карточке зала (по умолчанию 1).
// Аренда занимает зал целиком.
// ---------------------------------------------------------------------------
function hallPar_() { return parseJson_(settings_().hallPar, {}) || {}; }
const hm_ = t => { const m = String(t || '').match(/^(\d{1,2}):(\d{2})/); return m ? +m[1] * 60 + +m[2] : -1; };
const mh_ = n => String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
const WHOLE_ = h => /весь|все |целиком|клуб/i.test(String(h || ''));
/** Что идёт в зале в этот день: [{a, b, rent, id, title}] — занятия и аренда. */
function hallDay_(hall, date, skipSlot) {
  const out = [];
  tbl_('slots').rows.forEach(s => {
    if (s.status === 'cancelled' || s.date !== date || s.id === skipSlot || !s.hall) return;
    if (s.hall !== hall && !WHOLE_(s.hall)) return;
    const a = hm_(s.time); if (a < 0) return;
    out.push({ a, b: a + Math.round((+s.hours || 1) * 60), rent: WHOLE_(s.hall), id: s.id, title: s.title });
  });
  tbl_('rent').rows.forEach(r => {
    if (!r.hall || (r.hall !== hall && !WHOLE_(r.hall))) return;
    const end = r.unit === 'day' ? (r.endDate || r.date) : r.date;
    if (date < r.date || date > end) return;
    const a = hm_(r.time), whole = r.unit === 'day' && (a < 0 || !(+r.hours));
    if (!whole && a < 0) return;
    out.push({ a: whole ? 0 : a, b: whole ? 1440 : a + Math.round((+r.hours || 1) * 60), rent: true, title: 'Аренда: ' + r.renter });
  });
  return out;
}
/** Поместится ли ещё одно занятие в зал [a, b) — с учётом «одновременно занятий» и аренды. */
function hallFits_(hall, date, a, b, skipSlot) {
  if (!hall) return true;
  const par = Math.max(1, +hallPar_()[hall] || 1);
  const xs = hallDay_(hall, date, skipSlot).filter(x => x.a < b && a < x.b);
  if (xs.some(x => x.rent)) return false;
  for (let t = a; t < b; t += 5) if (xs.filter(x => x.a <= t && t < x.b).length >= par) return false; // пик загрузки
  return true;
}
function hallList_() { return String(settings_().halls || '').split(',').map(x => x.trim()).filter(Boolean); }
/** Убрать зал из списка приложения (формы слотов и аренды) и из карты одновременных занятий. */
function hallUnlist_(name) {
  const list = hallList_().filter(x => x !== name);
  setSetting_('halls', list.join(', '));
  const par = hallPar_();
  if (par[name] !== undefined) { delete par[name]; setSetting_('hallPar', JSON.stringify(par)); }
}
/** Добавить зал в список приложения, если его там ещё нет. */
function hallListAdd_(name) {
  const n = String(name || '').replace(/,/g, ' ').trim().slice(0, 100);
  if (!n) return;
  const list = hallList_();
  if (list.indexOf(n) < 0) setSetting_('halls', list.concat([n]).join(', '));
}
/** Занятость тренера в день: слоты (кроме отменённых). */
function trainerBusy_(trainerId, date) {
  return tbl_('slots').rows.filter(s => s.trainerId === trainerId && s.date === date && s.status !== 'cancelled' && hm_(s.time) >= 0)
    .map(s => { const a = hm_(s.time); return { a, b: a + Math.round((+s.hours || 1) * 60) }; });
}
/** Свободные промежутки «окна» минус занятия тренера (не короче 30 минут). */
function availFree_(w, nowMin) {
  let parts = [[hm_(w.from), hm_(w.to)]];
  if (nowMin != null) parts = parts.map(p => [Math.max(p[0], Math.ceil(nowMin / 30) * 30), p[1]]);
  trainerBusy_(w.trainerId, w.date).forEach(x => {
    parts = parts.flatMap(p => x.b <= p[0] || x.a >= p[1] ? [p] : [[p[0], x.a], [x.b, p[1]]]);
  });
  return parts.filter(p => p[1] - p[0] >= 30);
}
/** Для load_: сотрудникам — все «окна» на 2 месяца; ученику — свободные промежутки для заявки. */
function availFor_(user) {
  const td = today_(), till = addDays_(td, 60);
  const rows = tbl_('avail').rows.filter(w => w.date >= td && w.date <= till);
  if (user.role !== 'client') return { avail: rows };
  const nowMin = (() => { const t = Utilities.formatDate(new Date(), tz_(), 'HH:mm'); return hm_(t); })();
  const TR = {}; tbl_('trainers').rows.forEach(t => { TR[t.id] = t; });
  const free = [];
  rows.filter(w => w.date <= addDays_(td, 30) && TR[w.trainerId] && TR[w.trainerId].active).forEach(w => availFree_(w, w.date === td ? nowMin + 60 : null).forEach(p =>
    free.push({ id: w.id, trainerId: w.trainerId, trainerName: TR[w.trainerId].name, date: w.date, from: mh_(p[0]), to: mh_(p[1]), hall: w.hall || '' })));
  return { free: free.sort((a, b) => (a.date + a.from).localeCompare(b.date + b.from)) };
}
function saveAvail_(user, p) {
  const trainerId = user.role === 'trainer' ? user.trainerId : req_(p.trainerId, 'Выберите тренера');
  const t = must_('trainers', trainerId, 'Тренер');
  if (!isDate_(p.date) || p.date < today_()) throw new Error('Укажите дату не раньше сегодняшней');
  const a = hm_(p.from), b = hm_(p.to);
  if (a < 0 || b < 0 || b - a < 30) throw new Error('Укажите время: «с» раньше «до», не меньше 30 минут');
  const d = { trainerId, trainerName: t.name, from: mh_(a), to: mh_(b), hall: String(p.hall || '').trim(), note: String(p.note || '').slice(0, 300) };
  if (p.id) {
    const o = must_('avail', p.id, 'Свободное время');
    if (user.role === 'trainer' && o.trainerId !== user.trainerId) throw new Error('Это не ваше время');
    update_('avail', o.id, Object.assign(d, { date: p.date }));
    return o.id;
  }
  const weeks = Math.min(Math.max(+p.repeatWeeks || 0, 0), 12);
  const rows = [];
  for (let w = 0; w <= weeks; w++) rows.push(Object.assign({}, d, { date: addDays_(p.date, 7 * w), createdBy: user.name }));
  return insertMany_('avail', rows)[0];
}
function deleteAvail_(user, p) {
  const o = must_('avail', p.id, 'Свободное время');
  if (user.role === 'trainer' && o.trainerId !== user.trainerId) throw new Error('Это не ваше время');
  del_('avail', o.id);
  return o.id;
}
/** Ученик просит индивидуальное занятие в свободное время тренера: создаётся слот на 1 место и заявка (или сразу запись). */
function requestInd_(user, p) {
  const cid = user.role === 'client' ? user.clientId : req_(p.clientId, 'Выберите ученика');
  const t = must_('trainers', req_(p.trainerId, 'Выберите тренера'), 'Тренер');
  if (!isDate_(p.date) || p.date < today_()) throw new Error('Выберите дату');
  const a = hm_(p.time), len = Math.round((+p.hours || 1) * 60);
  if (a < 0 || len < 30 || len > 240) throw new Error('Выберите время и длительность');
  if (p.date === today_() && a < hm2min_(clubNowHM_())) throw new Error('Это время уже прошло — выберите другое');
  const b = a + len;
  // Лок уже взят в api_ (действие объявлено write:true). Второй waitLock и releaseLock
  // в finally снимали внешнюю блокировку раньше времени — защита от гонок ломалась.
  const wins = tbl_('avail').rows.filter(w => w.trainerId === t.id && w.date === p.date);
  const w = wins.find(x => availFree_(x).some(q => q[0] <= a && b <= q[1]));
  if (!w) throw new Error('Это время у тренера уже занято — выберите другое');
  // зал: из «окна», иначе любой, где есть место
  const halls = w.hall ? [w.hall] : hallList_();
  const hall = halls.find(h => hallFits_(h, p.date, a, b)) || (halls.length ? null : '');
  if (hall === null) throw new Error(w.hall ? 'В зале «' + w.hall + '» в это время нет места — выберите другое время' : 'Все залы в это время заняты — выберите другое время');
  const ty = tbl_('dict').rows.find(x => x.group === 'type' && typeKind_(x.id) === 'ind' && x.active !== false);
  const type = ty ? ty.id : 'ind';
  const sid = insert_('slots', { date: p.date, time: mh_(a), hours: len / 60, trainerId: t.id, trainerName: t.name, type, title: 'Индивидуальное занятие',
    capacity: 1, status: 'open', notes: String(p.note || '').slice(0, 300), createdBy: user.name || 'ученик', hall, origin: 'request' });
  try { return { slotId: sid, bookingId: book_(user.role === 'client' ? user : { role: 'client', clientId: cid }, { slotId: sid }) }; }
  catch (e) { del_('slots', sid); throw e; }
}
/** Слот, созданный заявкой ученика, освобождается, если заявку отклонили или ученик её отменил. */
function requestSlotFree_(s) {
  if (!s || s.origin !== 'request' || s.status !== 'open') return;
  if (tbl_('bookings').rows.some(b => b.slotId === s.id && bLive_(b))) return;
  update_('slots', s.id, { status: 'cancelled' });
}

const MEDIA_SHEETS = {
  avatars: ['Аватары', [['id', 'ID'], ['kind', 'Тип'], ['refId', 'ID карточки'], ['name', 'Чьё фото'], ['fileId', 'Файл на Диске'],
    ['data', 'Миниатюра'], ['updatedAt', 'Обновлено']]],
  items: ['Галерея', [['id', 'ID'], ['date', 'Дата'], ['type', 'Тип'], ['title', 'Описание'], ['festId', 'ID мероприятия'], ['festTitle', 'Мероприятие'],
    ['clientIds', 'ID учеников'], ['names', 'Кто на фото / видео'], ['fileId', 'Файл на Диске'], ['url', 'Ссылка'], ['mime', 'Формат'],
    ['size', 'Размер, байт'], ['preview', 'Миниатюра'], ['author', 'Кто добавил'], ['createdAt', 'Добавлено']]],
  halls: ['Залы', [['id', 'ID'], ['name', 'Зал в приложении'], ['full', 'Название на сайте'], ['address', 'Адрес'], ['area', 'Площадь, м²'],
    ['fileId', 'Фото на Диске'], ['thumbId', 'Уменьшенное фото'], ['src', 'ID на сайте'], ['updatedAt', 'Обновлено'],
    ['descr', 'Описание'], ['capacity', 'Вместимость, пар'], ['floor', 'Этаж'], ['price', 'Аренда, ₽/час'], ['features', 'Оснащение'],
    ['color', 'Цвет'], ['sort', 'Порядок'], ['active', 'Работает'], ['more', 'Ещё фото']]],
};
const MEDIA_MAX = 25 * 1024 * 1024;
// ---------------------------------------------------------------------------
// Фирменные шрифты сайта ano.dance: сервер скачивает их один раз, хранит копию
// в папке «Медиа/Оформление» и отдаёт приложению (с сайта напрямую браузер их не даёт).
// ---------------------------------------------------------------------------
const BRAND_FONTS = { eddy: 'https://ano.dance/fonts/eddy-mits.otf', fog: 'https://ano.dance/fonts/FoglihtenNo.otf' };
function brandFont_(p) {
  const k = String((p && p.f) || '');
  if (!BRAND_FONTS[k]) throw new Error('Нет такого шрифта');
  const c = cache_();
  try {
    const n = Number(c.get('bf_' + k) || 0);
    if (n) {
      const keys = []; for (let i = 0; i < n; i++) keys.push('bf_' + k + '_' + i);
      const got = c.getAll(keys);
      if (keys.every(x => got[x])) return { f: k, b64: keys.map(x => got[x]).join('') };
    }
  } catch (e) { /* кэш недоступен */ }
  let bytes = null;
  const id = settings_()['brandfont_' + k];
  if (id) { try { bytes = DriveApp.getFileById(id).getBlob().getBytes(); } catch (e) { bytes = null; } }
  if (!bytes) {
    const r = UrlFetchApp.fetch(BRAND_FONTS[k], { muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) throw new Error('Шрифт недоступен');
    const blob = r.getBlob().setName(k + '.otf');
    bytes = blob.getBytes();
    try {
      const f = mediaSub_('Оформление').createFile(blob);
      withLock_(() => setSetting_('brandfont_' + k, f.getId()));
    } catch (e) { /* без копии на Диске */ }
  }
  const b64 = Utilities.base64Encode(bytes);
  try {
    const put = {}; let n = 0;
    for (let i = 0; i < b64.length; i += 90000) put['bf_' + k + '_' + (n++)] = b64.slice(i, i + 90000);
    put['bf_' + k] = String(n);
    c.putAll(put, 21600);
  } catch (e) { /* без кэша */ }
  return { f: k, b64 };
}
function mediaFolder_() { return folder_('media', 'Медиа'); }
function mediaSub_(name, parent) {
  const f = parent || mediaFolder_();
  const it = f.getFoldersByName(name);
  return it.hasNext() ? it.next() : f.createFolder(name);
}
function mediaSs_() {
  if (_cache.__mss) return _cache.__mss;
  const id = settings_().media_ssid;
  let ss = null;
  if (id) {
    // проверка «не в корзине» — раз в 6 часов: обращение к Диску медленное
    let ok = false; try { ok = cache_().get('mss_ok') === id; } catch (e) { ok = false; }
    try {
      if (ok || !DriveApp.getFileById(id).isTrashed()) { ss = SpreadsheetApp.openById(id); if (!ok) { try { cache_().put('mss_ok', id, 21600); } catch (e) { /* без кэша */ } } }
    } catch (e) { ss = null; }
  }
  if (!ss) {
    ss = SpreadsheetApp.create('Медиа — ' + CLUB_NAME);
    DriveApp.getFileById(ss.getId()).moveTo(mediaFolder_());
    setSetting_('media_ssid', ss.getId());
  }
  const names = ss.getSheets().map(x => x.getName());
  Object.keys(MEDIA_SHEETS).forEach(k => {
    const [title, cols] = MEDIA_SHEETS[k];
    if (names.indexOf(title) >= 0) return;
    const sh = ss.insertSheet(title);
    sh.getRange(1, 1, 1, cols.length).setValues([cols.map(c => c[1])]).setFontWeight('bold');
    sh.getRange(2, 1, sh.getMaxRows() - 1, cols.length).setNumberFormat('@');
    sh.setFrozenRows(1);
  });
  ss.getSheets().forEach(sh => { if (ss.getSheets().length > 2 && !Object.keys(MEDIA_SHEETS).some(k => MEDIA_SHEETS[k][0] === sh.getName())) { try { ss.deleteSheet(sh); } catch (e) { /* оставим */ } } });
  _cache.__mss = ss;
  return ss;
}
function mrows_(k) {
  const ck = '__m_' + k;
  if (_cache[ck]) return _cache[ck];
  const cols = MEDIA_SHEETS[k][1];
  const sh = mediaSs_().getSheetByName(MEDIA_SHEETS[k][0]);
  const n = sh.getLastRow();
  const vals = n > 1 ? sh.getRange(2, 1, n - 1, cols.length).getValues() : [];
  _cache[ck] = vals.map((r, i) => { const o = { _r: i + 2 }; cols.forEach((c, j) => { o[c[0]] = r[j] instanceof Date ? Utilities.formatDate(r[j], tz_(), 'yyyy-MM-dd HH:mm:ss') : String(r[j]); }); return o; }).filter(o => o.id);
  return _cache[ck];
}
function mwrite_(k, o, row) {
  const cols = MEDIA_SHEETS[k][1];
  const sh = mediaSs_().getSheetByName(MEDIA_SHEETS[k][0]);
  const vals = [cols.map(c => o[c[0]] == null ? '' : String(o[c[0]]))];
  const r = row || sh.getLastRow() + 1;
  sh.getRange(r, 1, 1, cols.length).setNumberFormat('@').setValues(vals);
  delete _cache['__m_' + k];
  if (k === 'avatars') { try { cache_().remove('av_v'); } catch (e) { /* без кэша */ } }
  return r;
}
function mdelete_(k, o) {
  mediaSs_().getSheetByName(MEDIA_SHEETS[k][0]).deleteRow(o._r);
  delete _cache['__m_' + k];
  if (k === 'avatars') { try { cache_().remove('av_v'); } catch (e) { /* без кэша */ } }
}
function trashFile_(id) { if (id) { try { DriveApp.getFileById(id).setTrashed(true); } catch (e) { /* уже удалён */ } } }
function safeName_(s) { return String(s || '').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'без имени'; }

/** Переносит фото профиля из основной таблицы (лист «Фото») в медиа-таблицу и папку — один раз. */
function migrateAvatars_() {
  if (settings_().media_mig) return;
  const sh = ss_().getSheetByName('Фото');
  if (sh && sh.getLastRow() > 1) {
    const vals = sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues();
    vals.forEach(r => { if (r[1] && r[2] && /^data:image/.test(String(r[3]))) { try { avatarStore_(String(r[1]), String(r[2]), String(r[3])); } catch (e) { /* пропустим битое */ } } });
  }
  if (sh) { try { ss_().deleteSheet(sh); } catch (e) { /* нет прав — оставим */ } }
  setSetting_('media_mig', '1');
}
function avatarOwnerName_(kind, refId) {
  const t = kind === 'client' ? 'clients' : kind === 'trainer' ? 'trainers' : 'users';
  const r = find_(t, refId);
  return r ? r.name : refId;
}
function avatarStore_(kind, refId, data) {
  const name = avatarOwnerName_(kind, refId);
  const blob = Utilities.newBlob(Utilities.base64Decode(data.split(',')[1]), 'image/jpeg', safeName_(name) + '.jpg');
  const file = mediaSub_('Аватары').createFile(blob);
  const ex = mrows_('avatars').find(a => a.kind === kind && a.refId === refId);
  if (ex) trashFile_(ex.fileId);
  const o = { id: ex ? ex.id : newId_(10), kind, refId, name, fileId: file.getId(), data, updatedAt: now_() };
  mwrite_('avatars', o, ex ? ex._r : null);
  return o.updatedAt + '|' + o.fileId;
}

// ---------------------------------------------------------------------------
// Фото-аватары
// ---------------------------------------------------------------------------
function avatarAllowed_(user, kind, refId) {
  if (isStaff_(user)) return true;
  if (kind === 'user') return refId === user.id;
  if (user.role === 'trainer') return kind === 'trainer' && refId === user.trainerId;
  if (user.role === 'client') return kind === 'client' && refId === user.clientId;
  return false;
}
function avatarSet_(user, p) {
  const kind = p.kind, refId = String(p.refId || '');
  if (['client', 'trainer', 'user'].indexOf(kind) < 0 || !refId) throw new Error('Неизвестно, чьё фото');
  if (!avatarAllowed_(user, kind, refId)) throw new Error('Можно менять только своё фото');
  const data = String(p.data || '');
  if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(data)) throw new Error('Это не изображение');
  if (data.length > 48000) throw new Error('Фото слишком большое');
  migrateAvatars_();
  return avatarStore_(kind, refId, data);
}
function avatarDel_(user, p) {
  if (!avatarAllowed_(user, p.kind, p.refId)) throw new Error('Можно удалить только своё фото');
  migrateAvatars_();
  const ex = mrows_('avatars').find(a => a.kind === p.kind && a.refId === p.refId);
  if (!ex) return 0;
  trashFile_(ex.fileId);
  mdelete_('avatars', ex);
  return 1;
}
function avatarsLoad_(user, p) {
  const have = (p && p.have) || {};
  // быстрый путь: у устройства уже все актуальные фото — таблицу «Медиа» не открываем
  let cv = null; try { cv = cache_().get('av_v'); } catch (e) { cv = null; }
  if (cv) {
    const v0 = JSON.parse(cv);
    if (Object.keys(v0).every(k => have[k] === v0[k])) return { v: v0, data: {} };
  }
  migrateAvatars_();
  const v = {}, data = {};
  mrows_('avatars').forEach(a => {
    const k = a.kind + ':' + a.refId;
    v[k] = a.updatedAt + '|' + a.fileId;
    if (have[k] !== v[k]) data[k] = a.data;
  });
  try { const j = JSON.stringify(v); if (j.length < 90000) cache_().put('av_v', j, 21600); } catch (e) { /* без кэша */ }
  return { v, data };
}

// ---------------------------------------------------------------------------
// Галерея: фото, видео и ссылки с занятий, турниров и мероприятий
// ---------------------------------------------------------------------------
function mediaView_(o) {
  return { id: o.id, date: o.date, type: o.type, title: o.title, festId: o.festId, festTitle: o.festTitle, clientIds: ids_(o.clientIds), names: o.names,
    url: o.url, mime: o.mime, size: +o.size || 0, preview: o.preview, author: o.author, createdAt: o.createdAt, hasFile: !!o.fileId };
}
function mediaList_(user, p) {
  let list = mrows_('items').slice();
  if (user.role === 'client') list = list.filter(o => ids_(o.clientIds).indexOf(user.clientId) >= 0);
  if (p.festId) list = list.filter(o => o.festId === p.festId);
  if (p.clientId) list = list.filter(o => ids_(o.clientIds).indexOf(p.clientId) >= 0);
  if (p.type) list = list.filter(o => o.type === p.type);
  list.sort((a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt));
  const total = list.length;
  const res = { total, items: list.slice(0, Math.min(200, +p.limit || 60)).map(mediaView_) };
  if (user.role === 'admin') { res.folderUrl = mediaFolder_().getUrl(); res.sheetUrl = mediaSs_().getUrl(); }
  return res;
}
function mediaType_(mime, url) {
  if (/^image\//.test(mime)) return 'photo';
  if (/^video\//.test(mime)) return 'video';
  if (url && /youtu\.?be|vk\.com\/video|rutube|vimeo/i.test(url)) return 'video';
  return url ? 'link' : 'file';
}
function mediaAdd_(user, p) {
  const isLink = !p.data;
  const url = String(p.url || '').trim();
  if (isLink && !/^https?:\/\//i.test(url)) throw new Error('Ссылка должна начинаться с https://');
  const fest = p.festId ? find_('fests', p.festId) : null;
  const cids = [].concat(p.clientIds || []).filter(id => find_('clients', id));
  if (user.role === 'trainer') {
    const mine = typeof toolClientIds_ === 'function' ? toolClientIds_(user) : null;
    if (mine && cids.some(id => !mine[id])) throw new Error('Можно отмечать только своих учеников');
  }
  const date = isDate_(p.date) ? p.date : fest ? fest.date : today_();
  const o = { id: newId_(10), date, title: String(p.title || '').slice(0, 300), festId: fest ? fest.id : '', festTitle: fest ? fest.title : '',
    clientIds: cids.join(','), names: cids.map(id => nameOf_('clients', id)).join(', '), fileId: '', url: isLink ? url : '', mime: '', size: 0,
    preview: /^data:image\/jpeg;base64,/.test(String(p.preview || '')) && String(p.preview).length <= 48000 ? p.preview : '', author: user.name, createdAt: now_() };
  if (!isLink) {
    const b64 = String(p.data || '').replace(/^data:[^;]+;base64,/, '');
    // размер оцениваем по длине base64 ДО декодирования: иначе файл на 30 МБ сначала разворачивается в памяти
    if (Math.floor(b64.replace(/[^A-Za-z0-9+/=]/g, '').length * 3 / 4) > MEDIA_MAX + 4096)
      throw new Error('Файл больше 25 МБ. Длинное видео загрузите на YouTube, Google Диск или VK и добавьте ссылкой.');
    const bytes = Utilities.base64Decode(b64);
    if (bytes.length > MEDIA_MAX) throw new Error('Файл больше 25 МБ. Длинное видео загрузите на YouTube, Google Диск или VK и добавьте ссылкой.');
    const mime = String(p.mime || 'application/octet-stream');
    if (!/^(image|video)\//.test(mime)) throw new Error('Можно загружать только фото и видео');
    const sub = mediaSub_(fest ? safeName_(ruDate_(fest.date) + ' ' + fest.title) : date.slice(0, 7), mediaSub_('Фото и видео'));
    const file = sub.createFile(Utilities.newBlob(bytes, mime, safeName_(p.name || ('файл ' + date))));
    if (o.title) file.setDescription(o.title + (o.names ? ' — ' + o.names : ''));
    o.fileId = file.getId(); o.mime = mime; o.size = bytes.length;
  }
  o.type = mediaType_(o.mime, o.url);
  mwrite_('items', o);
  return mediaView_(o);
}
function mediaSave_(user, p) {
  const o = mrows_('items').find(x => x.id === p.id);
  if (!o) throw new Error('Не найдено');
  if (!isStaff_(user) && o.author !== user.name) throw new Error('Можно менять только то, что добавили сами');
  const fest = p.festId ? find_('fests', p.festId) : null;
  const cids = [].concat(p.clientIds || []).filter(id => find_('clients', id));
  Object.assign(o, { title: String(p.title || '').slice(0, 300), date: isDate_(p.date) ? p.date : o.date, festId: fest ? fest.id : '', festTitle: fest ? fest.title : '',
    clientIds: cids.join(','), names: cids.map(id => nameOf_('clients', id)).join(', ') });
  mwrite_('items', o, o._r);
  return mediaView_(o);
}
function mediaDel_(user, p) {
  const o = mrows_('items').find(x => x.id === p.id);
  if (!o) return 0;
  if (!isStaff_(user) && o.author !== user.name) throw new Error('Можно удалить только то, что добавили сами');
  trashFile_(o.fileId);
  mdelete_('items', o);
  return 1;
}
/** Сам файл: фото до 8 МБ отдаём в приложение, видео — ссылкой на Google Диск. */
function mediaGet_(user, p) {
  const o = mrows_('items').find(x => x.id === p.id);
  if (!o) throw new Error('Не найдено');
  if (user.role === 'client' && ids_(o.clientIds).indexOf(user.clientId) < 0) throw new Error('Нет доступа');
  if (!o.fileId) return { url: o.url };
  const f = DriveApp.getFileById(o.fileId);
  const res = { driveUrl: f.getUrl(), name: f.getName(), mime: o.mime };
  if (+o.size <= 8 * 1024 * 1024) res.data = Utilities.base64Encode(f.getBlob().getBytes());
  return res;
}

// ---------------------------------------------------------------------------
// Главная и загрузка модуля
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Карточки залов: фото, площадь, адрес. Можно загрузить с сайта ano.dance.
// Фото лежат в папке «Медиа/Залы», список — на листе «Залы» таблицы «Медиа».
// ---------------------------------------------------------------------------
const HALLS_API = 'https://ano.dance/booking/api/halls';
function hallMore_(h) { try { return JSON.parse(h.more || '[]') || []; } catch (e) { return []; } }
function hallView_(h) {
  return { id: h.id, name: h.name, full: h.full, address: h.address, area: Number(h.area) || 0, photo: !!(h.thumbId || h.fileId), ver: h.updatedAt,
    descr: h.descr || '', capacity: Number(h.capacity) || 0, floor: h.floor || '', price: Number(h.price) || 0, features: h.features || '',
    color: h.color || '', sort: Number(h.sort) || 0, active: h.active !== 'нет', pics: (h.fileId ? 1 : 0) + hallMore_(h).length };
}
function hallsList_() {
  const par = hallPar_();
  return mrows_('halls').map(hallView_).map(h => Object.assign(h, { parallel: +par[h.name] || 1 })).sort((a, b) => (a.sort || 999) - (b.sort || 999) || a.name.localeCompare(b.name));
}
function hallHeader_() {
  const cols = MEDIA_SHEETS.halls[1];
  mediaSs_().getSheetByName(MEDIA_SHEETS.halls[0]).getRange(1, 1, 1, cols.length).setValues([cols.map(c => c[1])]).setFontWeight('bold');
}
function hallFind_(id) { const h = mrows_('halls').find(x => x.id === id); if (!h) throw new Error('Зал не найден'); return h; }
/** Фото № n (0 — главное). Отдаёт уменьшенную копию, если она есть. */
function hallPhoto_(user, p) {
  const h = hallFind_(p.id);
  const n = Number(p.n) || 0;
  const ph = n === 0 ? { f: h.fileId, t: h.thumbId } : hallMore_(h)[n - 1];
  if (!ph || !ph.f) return { none: 1 };
  const id = (!p.full && ph.t) || ph.f;
  const f = DriveApp.getFileById(id);
  const size = f.getSize();
  // в ответ кладём только разумный объём; большой файл открывается по ссылке на Диск
  if (size > 8 * 1024 * 1024) return { thumb: false, mime: f.getMimeType(), driveUrl: DriveApp.getFileById(ph.f).getUrl(), tooBig: 1 };
  return { thumb: id === ph.t, mime: f.getMimeType(), data: Utilities.base64Encode(f.getBlob().getBytes()), driveUrl: DriveApp.getFileById(ph.f).getUrl() };
}
function hallStoreImg_(data, name, maxLen) {
  const m = String(data || '').match(/^data:image\/(jpeg|png|webp);base64,(.+)$/);
  if (!m || m[2].length > maxLen) throw new Error('Неверное фото');
  return mediaSub_('Залы').createFile(Utilities.newBlob(Utilities.base64Decode(m[2]), 'image/' + m[1], safeName_(name) + '.' + (m[1] === 'jpeg' ? 'jpg' : m[1]))).getId();
}
/** Уменьшенную копию фото делает браузер первого, кто открыл зал, — дальше все получают лёгкий файл. */
function hallThumb_(user, p) {
  const h = hallFind_(p.id);
  const n = Number(p.n) || 0;
  if (n === 0) {
    if (h.thumbId || !h.fileId) return true;
    h.thumbId = hallStoreImg_(p.data, (h.name || h.full) + ' — уменьшенное', 600000);
  } else {
    const more = hallMore_(h); const ph = more[n - 1];
    if (!ph || ph.t) return true;
    ph.t = hallStoreImg_(p.data, h.name + ' ' + n + ' — уменьшенное', 600000);
    h.more = JSON.stringify(more);
  }
  mwrite_('halls', h, h._r);
  return true;
}
function hallSave_(user, p) {
  const all = mrows_('halls');
  let h = p.id ? all.find(x => x.id === p.id) : null;
  if (p.id && !h) throw new Error('Зал не найден');
  const name = String(p.name || '').trim().replace(/,/g, ' ').slice(0, 100);
  if (!name) throw new Error('Укажите название зала');
  if (all.some(x => x.name === name && (!h || x.id !== h.id))) throw new Error('Зал с таким названием уже есть');
  const oldName = h ? h.name : '';
  h = h || { id: newId_(10), fileId: '', thumbId: '', src: '', full: '', more: '[]' };
  h.name = name;
  const num = v => Number(v) > 0 ? Math.round(Number(v) * 100) / 100 : '';
  ['address', 'floor', 'color'].forEach(k => { if (p[k] !== undefined) h[k] = String(p[k] || '').slice(0, 200); });
  if (p.full !== undefined) h.full = String(p.full || '').slice(0, 150);
  if (p.descr !== undefined) h.descr = String(p.descr || '').slice(0, 4000);
  if (p.features !== undefined) h.features = [].concat(p.features || []).join(',').split(',').map(x => x.trim()).filter(Boolean).slice(0, 30).join(', ');
  ['area', 'capacity', 'price', 'sort'].forEach(k => { if (p[k] !== undefined) h[k] = num(p[k]); });
  if (p.active !== undefined) h.active = p.active ? '' : 'нет';
  if (p.photo) {
    const fid = hallStoreImg_(p.photo, name, 20 * 1024 * 1024);
    if (h.fileId) trashFile_(h.fileId);
    if (h.thumbId) trashFile_(h.thumbId);
    h.fileId = fid; h.thumbId = p.thumb ? hallStoreImg_(p.thumb, name + ' — уменьшенное', 600000) : '';
  }
  if (p.parallel !== undefined || (oldName && oldName !== name)) {
    // сколько занятий одновременно (несколько тренеров с учениками);
    // при переименовании переносим значение на новое имя, иначе в карте оставался старый ключ
    const par = hallPar_();
    if (oldName && oldName !== name && par[oldName] !== undefined) { par[name] = par[oldName]; delete par[oldName]; }
    if (p.parallel !== undefined) par[name] = Math.min(Math.max(Math.round(+p.parallel) || 1, 1), 20);
    setSetting_('hallPar', JSON.stringify(par));
  }
  h.updatedAt = now_();
  hallHeader_();
  mwrite_('halls', h, h._r || null);
  // список залов приложения (формы слотов и аренды) и переименование в записях
  const list = String(settings_().halls || '').split(',').map(x => x.trim()).filter(Boolean);
  let changed = false;
  if (oldName && oldName !== name) {
    const i = list.indexOf(oldName);
    if (i >= 0) { list[i] = name; changed = true; }
    if (p.renameRecords !== false) {
      ['slots', 'rent'].forEach(t => tbl_(t).rows.filter(r => r.hall === oldName).forEach(r => update_(t, r.id, { hall: name })));
    }
  }
  if (list.indexOf(name) < 0) { list.push(name); changed = true; }
  if (changed) setSetting_('halls', list.join(', '));
  return hallView_(h);
}
function hallPhotoAdd_(user, p) {
  const h = hallFind_(p.id);
  const f = hallStoreImg_(p.photo, h.name, 20 * 1024 * 1024);
  const t = p.thumb ? hallStoreImg_(p.thumb, h.name + ' — уменьшенное', 600000) : '';
  if (!h.fileId) { h.fileId = f; h.thumbId = t; }
  else { const more = hallMore_(h); if (more.length >= 20) throw new Error('Не больше 20 фото у зала'); more.push({ f, t }); h.more = JSON.stringify(more); }
  h.updatedAt = now_();
  mwrite_('halls', h, h._r);
  return hallView_(h);
}
function hallPhotoDel_(user, p) {
  const h = hallFind_(p.id);
  const n = Number(p.n) || 0, more = hallMore_(h);
  if (n === 0) {
    trashFile_(h.fileId); trashFile_(h.thumbId);
    const nx = more.shift();
    h.fileId = nx ? nx.f : ''; h.thumbId = nx ? nx.t : '';
  } else {
    const ph = more.splice(n - 1, 1)[0];
    if (ph) { trashFile_(ph.f); trashFile_(ph.t); }
  }
  h.more = JSON.stringify(more); h.updatedAt = now_();
  mwrite_('halls', h, h._r);
  return hallView_(h);
}
function hallPhotoMain_(user, p) {
  const h = hallFind_(p.id);
  const n = Number(p.n) || 0, more = hallMore_(h);
  if (n < 1 || !more[n - 1]) return hallView_(h);
  const ph = more[n - 1];
  more[n - 1] = { f: h.fileId, t: h.thumbId };
  h.fileId = ph.f; h.thumbId = ph.t;
  h.more = JSON.stringify(more.filter(x => x.f)); h.updatedAt = now_();
  mwrite_('halls', h, h._r);
  return hallView_(h);
}
function hallDel_(user, p) {
  const h = mrows_('halls').find(x => x.id === p.id);
  if (!h) return true;
  trashFile_(h.fileId); trashFile_(h.thumbId);
  hallMore_(h).forEach(x => { trashFile_(x.f); trashFile_(x.t); });
  mdelete_('halls', h);
  hallUnlist_(h.name); // иначе удалённый зал остаётся в формах слотов и аренды
  return true;
}
/** Залы с сайта: название, адрес, площадь и фото. Совпадающие по названию привязываются к залам приложения. */
function hallsImport_() {
  const r = UrlFetchApp.fetch(HALLS_API, { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('Сайт ano.dance не ответил (' + r.getResponseCode() + ')');
  const site = JSON.parse(r.getContentText()) || [];
  const appHalls = String(settings_().halls || '').split(',').map(x => x.trim()).filter(Boolean);
  const norm = x => String(x || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9#]+/g, ' ').trim();
  let added = 0, updated = 0, photos = 0;
  site.forEach(sh => {
    const all = mrows_('halls');
    let h = all.find(x => x.src === sh._id);
    if (!h) {
      const used = all.map(x => x.name);
      const match = appHalls.find(a => used.indexOf(a) < 0 && norm(sh.name).indexOf(norm(a)) === 0)
        || appHalls.find(a => used.indexOf(a) < 0 && norm(a).split(' ').every(w => norm(sh.name).split(' ').indexOf(w) >= 0));
      const nm = String(sh.name || '').replace(/,/g, ' ').trim() || 'Зал';
      h = { id: newId_(10), name: match || nm, fileId: '', thumbId: '', src: sh._id };
      if (!match) hallListAdd_(nm); // импортированный зал должен появиться в формах слотов и аренды
      added++;
    } else updated++;
    h.full = String(sh.name || ''); h.address = String(sh.address || ''); h.area = Number(sh.area) || '';
    if (sh.hasPhoto && !h.fileId) {
      const ph = UrlFetchApp.fetch(HALLS_API + '/' + sh._id + '/photo', { muteHttpExceptions: true });
      if (ph.getResponseCode() === 200) {
        const blob = ph.getBlob();
        const mime = blob.getContentType() || 'image/webp';
        const f = mediaSub_('Залы').createFile(blob.setName(safeName_(h.full) + '.' + (mime.split('/')[1] || 'jpg')));
        h.fileId = f.getId(); h.thumbId = ''; photos++;
      }
    }
    h.updatedAt = now_();
    mwrite_('halls', h, h._r || null);
  });
  hallHeader_();
  return { added, updated, photos, halls: hallsList_() };
}

/** Свои сообщения администратора для окна «Что нового» (последние 30). */
function saveNews_(user, p) {
  let list = [];
  try { list = JSON.parse(settings_().news_custom || '[]') || []; } catch (e) { list = []; }
  if (p.del) list = list.filter(n => n.id !== p.del);
  if (p.item) {
    const it = p.item, roles = ['admin', 'manager', 'trainer', 'client'];
    const first = (it.items && it.items[0]) || {}; // без записи в items был TypeError
    const r = (first.r || []).filter(x => roles.indexOf(x) >= 0);
    list.unshift({ id: String(it.id).slice(0, 30), date: String(it.date || '').slice(0, 12), title: String(it.title || '').slice(0, 120),
      items: [{ t: String(first.t || '').slice(0, 2000), r: r }], custom: 1 });
  }
  list = list.slice(0, 30);
  setSetting_('news_custom', JSON.stringify(list));
  return list;
}
function saveHome_(user, p) {
  const s = JSON.stringify(p.layout || {});
  if (s.length > 4000) throw new Error('Слишком много настроек');
  setSetting_('home:' + user.id, s);
  return true;
}
function clubHome_(user, p) {
  const td = today_();
  const res = { fests: tbl_('fests').rows.filter(f => f.date >= td && f.status === 'active').sort((a, b) => a.date.localeCompare(b.date)).slice(0, 5)
    .map(f => ({ id: f.id, title: f.title, date: f.date, time: f.time, place: f.place, kind: f.kind, regs: tbl_('regs').rows.filter(g => g.festId === f.id && g.status !== 'cancelled').length, capacity: f.capacity })) };
  const w = [].concat(p.w || []);
  if (!w.length || w.indexOf('rating') >= 0) { const r = ratings_({ to: td }); res.rating = { avg: r.avg, total: r.total, trainers: r.trainers.map(t => ({ id: t.id, name: t.name, avg: t.avg, n: t.n })), low: r.low.slice(0, 3) }; }
  if (!w.length || w.indexOf('lost') >= 0) { const l = lost_(); res.lost = { days: l.days, withSub: l.withSub.slice(0, 8), gone: l.gone.slice(0, 8), n: l.withSub.length + l.gone.length }; }
  if (!w.length || w.indexOf('renew') >= 0) res.renew = renewals_().slice(0, 12);
  if ((user.role === 'admin' || (toolsAccess_()[user.role] || []).indexOf('money') >= 0) && (!w.length || w.indexOf('money') >= 0)) { const f = finance_({ from: p.from, to: p.to }); res.money = { total: f.total, receivable: f.receivable, unpaidRent: f.unpaidRent, from: f.from, to: f.to }; }
  return res;
}
function clubLoad_(user) {
  const C = clubSettings_();
  C.app_link = String(settings_().app_link || '');
  return { settings: C, kinds: FEST_KINDS, cats: listOf_(C.exp_cats), url: appUrl_(),
    fests: tbl_('fests').rows.slice().sort((a, b) => b.date.localeCompare(a.date)),
    regs: tbl_('regs').rows, shares: shares_(), expenses: tbl_('expenses').rows.slice(-600).reverse(), bot: clubCanTg_() };
}
function clubBotSave_(user, p) {
  ['bot_book', 'bot_rem3', 'bot_remHours', 'bot_fb', 'bot_bday', 'bday_text', 'lost_days', 'call_text', 'exp_cats', 'bot_renew', 'renew_days', 'app_link'].forEach(k => { if (k in p) setSetting_(k, String(p[k])); });
  try { clubSetCommands_(); } catch (e) { /* без бота */ }
  return true;
}
/** Меню команд бота в Telegram (кнопка «Меню» слева от поля ввода). */
function clubSetCommands_() {
  if (!clubCanTg_()) return;
  tgCall_('setMyCommands', { commands: [
    { command: 'schedule', description: 'Расписание и запись на занятия' }, { command: 'my', description: 'Мои записи' },
    { command: 'balance', description: 'Остаток часов' }, { command: 'events', description: 'Мероприятия клуба' },
    { command: 'login', description: 'Войти в приложение без пароля' }, { command: 'apk', description: 'Скачать приложение для Android' }, { command: 'next', description: 'Ближайшие занятия' }, { command: 'stop', description: 'Выключить уведомления' }, { command: 'on', description: 'Включить уведомления' }] });
}

const CLUB_HANDLER_TABS = {
  clubLoad: '*', renewals: ['renew'], renewRemind: ['renew'], savePay: ['renew'], lost: ['lost'], lostCall: ['lost'], ratings: ['rate'], saveGradeCrit: ['rate'],
  finance: ['money'], saveExpense: ['money'], deleteExpense: ['money'], shareCreate: ['hr'], shareOff: ['hr'],
  saveFest: ['fests'], deleteFest: ['fests'], saveReg: ['fests'], deleteReg: ['fests'], festInvite: ['fests'], festResults: ['fests'],
  substitute: ['subst'], clubBotSave: ['bot'], clubTickNow: ['bot'],
  mediaList: ['media', 'fests', 'passport', 'my'], mediaAdd: ['media', 'fests', 'passport'], mediaSave: ['media', 'fests', 'passport'], mediaDel: ['media', 'fests', 'passport'], mediaGet: ['media', 'fests', 'passport', 'my'],
};
function clubHandlers_() {
  const A = STAFF;
  return gateTools_({
    clubLoad: { roles: A, fn: clubLoad_ },
    clubHome: { roles: STAFF, fn: clubHome_ },
    saveHome: { roles: STAFF, write: true, fn: saveHome_ },
    markSeen: { roles: ['admin', 'manager', 'trainer', 'client'], write: true, fn: (u, p) => { setSetting_('seen:' + u.id, String(p.id || '').slice(0, 40)); return true; } },
    saveNews: { roles: ['admin'], write: true, fn: saveNews_ },
    joinWait: { roles: ['client', 'admin', 'manager'], write: true, fn: joinWaitApi_ },
    renewals: { roles: A, fn: () => renewals_() },
    renewRemind: { roles: A, write: true, fn: renewRemind_ },
    savePay: { roles: A, write: true, fn: savePay_ },
    lost: { roles: A, fn: (u, p) => lost_(p.days) },
    lostCall: { roles: A, write: true, fn: lostCall_ },
    ratings: { roles: A, fn: (u, p) => Object.assign(ratings_(p), { grades: gradesSummary_(p) }) },
    grades: { roles: ['admin', 'manager', 'trainer', 'client'], fn: gradesApi_ },
    saveGrade: { roles: ['admin', 'manager', 'trainer'], write: true, fn: saveGrade_ },
    deleteGrade: { roles: ['admin', 'manager', 'trainer'], write: true, fn: deleteGrade_ },
    saveGradeCrit: { roles: A, write: true, fn: saveGradeCrit_ },
    presentData: { roles: A, fn: presentData_ },
    auditLog: { roles: ['admin'], fn: auditLog_ },
    calendar: { roles: ['admin', 'manager', 'trainer'], fn: calendarData_ },
    devList: { roles: ['admin'], fn: devList_ },
    devImg: { roles: ['admin'], fn: devImg_ },
    devCreate: { roles: ['admin'], write: true, fn: devCreate_ },
    devReply: { roles: ['admin'], write: true, fn: devReply_ },
    devState: { roles: ['admin'], write: true, fn: devState_ },
    devSeen: { roles: ['admin'], write: true, fn: devSeen_ },
    devSettings: { roles: ['admin'], write: true, fn: devSettings_ },
    markedGet: { roles: ['admin', 'manager', 'trainer'], fn: markedGet_ },
    sendCard: { roles: A, write: true, fn: sendCard_ },
    finance: { roles: A, fn: (u, p) => finance_(p) },
    saveExpense: { roles: A, write: true, fn: saveExpense_ },
    deleteExpense: { roles: A, write: true, fn: (u, p) => del_('expenses', must_('expenses', p.id, 'Расход').id) },
    shareCreate: { roles: A, write: true, fn: shareCreate_ },
    shareOff: { roles: A, write: true, fn: (u, p) => update_('shares', must_('shares', p.id, 'Ссылка').id, { active: false }) && true },
    saveFest: { roles: A, write: true, fn: saveFest_ },
    deleteFest: { roles: A, write: true, fn: deleteFest_ },
    saveReg: { roles: A, write: true, fn: saveReg_ },
    deleteReg: { roles: A, write: true, fn: (u, p) => del_('regs', must_('regs', p.id, 'Участник').id) },
    festInvite: { roles: A, write: true, fn: festInvite_ },
    festResults: { roles: A, write: true, fn: festResults_ },
    substitute: { roles: A, write: true, fn: substitute_ },
    clubBotSave: { roles: A, write: true, fn: clubBotSave_ },
    clubTickNow: { roles: A, write: true, fn: () => clubTickRun_() },
    avatarSet: { roles: ALL, write: true, fn: avatarSet_ },
    avatarDel: { roles: ALL, write: true, fn: avatarDel_ },
    avatarsLoad: { roles: ALL, fn: avatarsLoad_ },
    mediaList: { roles: ALL, fn: mediaList_ },
    mediaAdd: { roles: ['admin', 'manager', 'trainer'], write: true, fn: mediaAdd_ },
    mediaSave: { roles: ['admin', 'manager', 'trainer'], write: true, fn: mediaSave_ },
    mediaDel: { roles: ['admin', 'manager', 'trainer'], write: true, fn: mediaDel_ },
    mediaGet: { roles: ALL, fn: mediaGet_ },
    hallsList: { roles: ALL, fn: hallsList_ },
    hallPhoto: { roles: ALL, fn: hallPhoto_ },
    hallThumb: { roles: ['admin', 'manager', 'trainer'], write: true, fn: hallThumb_ },
    hallSave: { roles: ['admin', 'manager'], write: true, fn: hallSave_ },
    hallPhotoAdd: { roles: ['admin', 'manager'], write: true, fn: hallPhotoAdd_ },
    hallPhotoDel: { roles: ['admin', 'manager'], write: true, fn: hallPhotoDel_ },
    hallPhotoMain: { roles: ['admin', 'manager'], write: true, fn: hallPhotoMain_ },
    hallDel: { roles: ['admin'], write: true, fn: hallDel_ },
    hallsImport: { roles: ['admin'], write: true, fn: hallsImport_ },
    saveAvail: { roles: ['admin', 'manager', 'trainer'], write: true, fn: saveAvail_ },
    deleteAvail: { roles: ['admin', 'manager', 'trainer'], write: true, fn: deleteAvail_ },
    requestInd: { roles: ['client', 'admin', 'manager'], write: true, fn: requestInd_ },
  }, CLUB_HANDLER_TABS);
}
