import { ORAL_QUESTIONS } from './questions-data.js';
import { GENETICS_PROBLEMS } from './problems-data.js';
import { renderQuestionScheme } from './schemes.js';

// === Storage Keys ===
const PROGRESS_KEY = 'molbio_rk2_progress_v1';
const THEME_KEY = 'molbio_rk2_theme_v1';
const PERSONA_KEY = 'molbio_rk2_persona_v1';
const VOICE_AUTO_KEY = 'molbio_rk2_voice_auto_v1';

// === State ===
let currentPersona = localStorage.getItem(PERSONA_KEY) === 'roast' ? 'roast' : 'normal';
let voiceAutoSpeak = localStorage.getItem(VOICE_AUTO_KEY) !== '0';

let questionsRendered = false;
let problemsRendered = false;

function loadProgress() {
  try {
    const raw = localStorage.getItem(PROGRESS_KEY);
    if (!raw) return { doneQuestions: [], doneProblems: [], pctHistory: [] };
    const p = JSON.parse(raw);
    return {
      doneQuestions: Array.isArray(p.doneQuestions) ? p.doneQuestions : [],
      doneProblems: Array.isArray(p.doneProblems) ? p.doneProblems : [],
      pctHistory: Array.isArray(p.pctHistory) ? p.pctHistory : []
    };
  } catch {
    return { doneQuestions: [], doneProblems: [], pctHistory: [] };
  }
}

let progress = loadProgress();
const deepNotesCache = new Map();

function saveProgress() {
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(progress));
  } catch {}
  renderStatsUI();
}

function recordAttempt({ questionId = null, problemId = null, score = 0, maxScore = 35 }) {
  if (questionId && !progress.doneQuestions.includes(questionId)) {
    progress.doneQuestions.push(questionId);
  }
  if (problemId && !progress.doneProblems.includes(problemId)) {
    progress.doneProblems.push(problemId);
  }
  if (maxScore > 0) {
    progress.pctHistory.push(Math.round((score / maxScore) * 100));
    if (progress.pctHistory.length > 60) progress.pctHistory.shift();
  }
  saveProgress();
}

function renderStatsUI() {
  const qCount = progress.doneQuestions.length;
  const pCount = progress.doneProblems.length;
  const qEl = document.getElementById('stat-questions');
  const pEl = document.getElementById('stat-problems');
  if (qEl) qEl.textContent = String(qCount);
  if (pEl) pEl.textContent = String(pCount);

  const barQ = document.getElementById('bar-questions');
  const barP = document.getElementById('bar-problems');
  if (barQ) barQ.style.width = `${Math.min(100, Math.round((qCount / ORAL_QUESTIONS.length) * 100))}%`;
  if (barP) barP.style.width = `${Math.min(100, Math.round((pCount / GENETICS_PROBLEMS.length) * 100))}%`;

  const avgEl = document.getElementById('stat-avg');
  const attEl = document.getElementById('stat-attempts');
  const n = progress.pctHistory.length;
  if (avgEl && attEl) {
    if (n === 0) {
      avgEl.textContent = '—';
      attEl.textContent = '0 проверенных ответов';
    } else {
      const avg = Math.round(progress.pctHistory.reduce((a, b) => a + b, 0) / n);
      avgEl.textContent = `${avg}%`;
      attEl.textContent = `Проверено ответов: ${n}`;
    }
  }
}

// === Theme, Persona & Voice Auto-Speak ===
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const btn = document.getElementById('theme-toggle');
  if (btn) btn.textContent = theme === 'dark' ? '☀️' : '🌙';
}

function initHeaderControls() {
  applyTheme(localStorage.getItem(THEME_KEY) || 'light');
  document.getElementById('theme-toggle')?.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    localStorage.setItem(THEME_KEY, next);
  });

  // Persona switch
  const personaBtns = document.querySelectorAll('.persona-btn');
  const syncPersonaUI = () => {
    personaBtns.forEach(b => b.classList.toggle('active', b.dataset.persona === currentPersona));
  };
  syncPersonaUI();
  personaBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      currentPersona = btn.dataset.persona;
      localStorage.setItem(PERSONA_KEY, currentPersona);
      syncPersonaUI();
    });
  });

  // Voice auto-speak toggle
  const voiceBtn = document.getElementById('voice-auto-toggle');
  const syncVoiceUI = () => {
    if (!voiceBtn) return;
    voiceBtn.classList.toggle('active', voiceAutoSpeak);
    voiceBtn.textContent = voiceAutoSpeak ? '🔊' : '🔇';
    voiceBtn.title = voiceAutoSpeak ? 'Автоозвучка реакции ИИ: ВКЛ' : 'Автоозвучка реакции ИИ: ВЫКЛ';
  };
  syncVoiceUI();
  voiceBtn?.addEventListener('click', () => {
    voiceAutoSpeak = !voiceAutoSpeak;
    localStorage.setItem(VOICE_AUTO_KEY, voiceAutoSpeak ? '1' : '0');
    if (!voiceAutoSpeak) stopSpeaking();
    syncVoiceUI();
  });
}

// === Speech Synthesis (TTS — ru-RU) ===
let cachedRuVoice = null;
let currentSpeakBtn = null;

function resolveRuVoice() {
  if (!('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices() || [];
  if (!voices.length) return cachedRuVoice;
  const ruVoices = voices.filter(v => (v.lang || '').toLowerCase().startsWith('ru'));
  cachedRuVoice =
    ruVoices.find(v => /google|yandex|milena|dmitry|svetlana|irina/i.test(v.name)) ||
    ruVoices[0] ||
    null;
  return cachedRuVoice;
}

if ('speechSynthesis' in window) {
  resolveRuVoice();
  window.speechSynthesis.onvoiceschanged = resolveRuVoice;
}

function stopSpeaking() {
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
  if (currentSpeakBtn) {
    currentSpeakBtn.textContent = '🔊 Озвучить';
    currentSpeakBtn = null;
  }
}

function cleanTextForSpeech(text = '') {
  return String(text)
    .replace(/[#*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function speakText(text, btn = null) {
  if (!('speechSynthesis' in window)) return;
  const wasSame = btn && currentSpeakBtn === btn;
  stopSpeaking();
  if (wasSame) return;

  const clean = cleanTextForSpeech(text);
  if (!clean) return;

  const utter = new SpeechSynthesisUtterance(clean);
  utter.lang = 'ru-RU';
  const voice = resolveRuVoice();
  if (voice) utter.voice = voice;
  utter.rate = currentPersona === 'roast' ? 1.12 : 1.03;
  utter.pitch = currentPersona === 'roast' ? 0.92 : 1.0;

  if (btn) {
    currentSpeakBtn = btn;
    btn.textContent = '⏹️ Стоп';
  }
  utter.onend = () => {
    if (btn && currentSpeakBtn === btn) {
      btn.textContent = '🔊 Озвучить';
      currentSpeakBtn = null;
    }
  };
  utter.onerror = () => {
    if (btn && currentSpeakBtn === btn) {
      btn.textContent = '🔊 Озвучить';
      currentSpeakBtn = null;
    }
  };

  window.speechSynthesis.speak(utter);
}

// === App State ===
let ticketCount = 0;
let currentTicket = {
  q1: null,
  q2: null,
  problem: null,
  scores: { q1: null, q2: null, problem: null }
};

let activeQuestionSection = 'Все';
let questionSearchQuery = '';
let activeProblemCategory = 'Все';
let activeRecognition = null;
let activeMicBtn = null;

// === Utilities ===
function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatInline(text) {
  return escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>');
}

function renderRichText(raw = '') {
  const cleaned = String(raw || '')
    .replace(/^```[a-z]*\s*/gim, '')
    .replace(/\s*```$/gim, '')
    .trim();
  if (!cleaned) return '';

  const lines = cleaned.split(/\r?\n/);
  const html = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      html.push('</ul>');
      inList = false;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeList();
      continue;
    }
    const headingMatch = line.match(/^#{1,4}\s+(.+)$/);
    if (headingMatch) {
      closeList();
      html.push(`<h4 class="rich-h">${formatInline(headingMatch[1])}</h4>`);
      continue;
    }
    const bulletMatch = line.match(/^(?:[-•*]|\d+\.)\s+(.+)$/);
    if (bulletMatch) {
      if (!inList) {
        html.push('<ul class="rich-list">');
        inList = true;
      }
      html.push(`<li>${formatInline(bulletMatch[1])}</li>`);
      continue;
    }
    closeList();
    html.push(`<p class="rich-p">${formatInline(line)}</p>`);
  }
  closeList();
  return html.join('');
}

function pickRandom(arr, excludeIds = new Set()) {
  const pool = arr.filter(item => !excludeIds.has(item.id));
  const list = pool.length ? pool : arr;
  return list[Math.floor(Math.random() * list.length)];
}

function gradeLetter(score100) {
  if (score100 >= 95) return 'A (отлично)';
  if (score100 >= 90) return 'A− (отлично)';
  if (score100 >= 85) return 'B+ (хорошо)';
  if (score100 >= 80) return 'B (хорошо)';
  if (score100 >= 75) return 'B− (хорошо)';
  if (score100 >= 70) return 'C+ (удовлетв.)';
  if (score100 >= 65) return 'C (удовлетв.)';
  if (score100 >= 60) return 'C− (удовлетв.)';
  if (score100 >= 50) return 'D (пороговый)';
  return 'F (пересдача)';
}

function switchTab(tabName) {
  stopSpeaking();
  document.querySelectorAll('.nav-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach(p => {
    p.classList.toggle('active', p.id === `panel-${tabName}`);
  });
  if (tabName === 'questions' && !questionsRendered) {
    questionsRendered = true;
    renderQuestionsTab();
  }
  if (tabName === 'problems' && !problemsRendered) {
    problemsRendered = true;
    renderProblemsTab();
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// === Speech Recognition (ru-RU) ===
const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

function toggleVoiceInput(btn, textarea) {
  if (!SpeechRecognition) {
    alert('Голосовой ввод поддерживается в Chrome, Edge и Safari. Ты можешь напечатать ответ вручную.');
    return;
  }

  stopSpeaking();

  if (activeRecognition) {
    const wasSame = activeMicBtn === btn;
    activeRecognition.stop();
    activeRecognition = null;
    if (activeMicBtn) {
      activeMicBtn.classList.remove('recording');
      activeMicBtn.textContent = '🎙️ Ответить голосом';
    }
    activeMicBtn = null;
    if (wasSame) return;
  }

  const rec = new SpeechRecognition();
  rec.lang = 'ru-RU';
  rec.continuous = true;
  rec.interimResults = true;

  const baseText = textarea.value.trim();
  let finalTranscript = baseText ? baseText + ' ' : '';

  rec.onstart = () => {
    activeRecognition = rec;
    activeMicBtn = btn;
    btn.classList.add('recording');
    btn.textContent = '⏹️ Остановить запись';
  };

  rec.onresult = event => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const part = event.results[i][0].transcript;
      if (event.results[i].isFinal) {
        finalTranscript += part + ' ';
      } else {
        interim += part;
      }
    }
    textarea.value = (finalTranscript + interim).trim();
  };

  rec.onerror = () => {
    btn.classList.remove('recording');
    btn.textContent = '🎙️ Ответить голосом';
    activeRecognition = null;
    activeMicBtn = null;
  };

  rec.onend = () => {
    btn.classList.remove('recording');
    btn.textContent = '🎙️ Ответить голосом';
    activeRecognition = null;
    activeMicBtn = null;
  };

  rec.start();
}

// === API Calls ===
async function apiPost(path, payload) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`Сервер вернул неожиданный ответ (HTTP ${res.status}).`);
  }
  if (!res.ok) throw new Error(data.error || `Ошибка сервера (HTTP ${res.status})`);
  return data;
}

async function checkHealth() {
  const badge = document.getElementById('ai-status');
  const txt = badge.querySelector('.status-text');
  try {
    const res = await fetch('/api/health');
    const data = await res.json();
    if (data.ai) {
      badge.classList.add('online');
      txt.textContent = 'ИИ активен';
    } else {
      txt.textContent = 'Демо-режим';
    }
  } catch {
    txt.textContent = 'Офлайн';
  }
}

// === Zoom Modal ===
const zoomModal = document.getElementById('zoom-modal');
const modalBody = document.getElementById('modal-body');

function openZoom(htmlContent) {
  modalBody.innerHTML = htmlContent;
  zoomModal.classList.remove('hidden');
}

function closeZoom() {
  zoomModal.classList.add('hidden');
  modalBody.innerHTML = '';
}

document.getElementById('modal-close').addEventListener('click', closeZoom);
zoomModal.addEventListener('click', e => {
  if (e.target === zoomModal) closeZoom();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeZoom();
});

// === Render Feedback + Spoken Reaction + Scheme + Follow-up ===
function renderFeedbackHTML(result, { questionId = null, slotKey, contextTitle, contextText }) {
  const pct = (result.score / result.maxScore) * 100;
  const tone = pct >= 75 ? 'good' : pct >= 55 ? 'mid' : 'low';
  const isRoast = currentPersona === 'roast';

  const listBlock = (cls, title, items) =>
    items && items.length
      ? `<div class="fb-block ${cls}"><h4>${title}</h4><ul>${items.map(i => `<li>${formatInline(i)}</li>`).join('')}</ul></div>`
      : '';

  const spokenHtml = result.spokenReaction
    ? `<div class="spoken-reaction-bar ${isRoast ? 'roast' : ''}">
        <div class="spoken-reaction-text">${isRoast ? '🔥' : '🎓'} ${escapeHtml(result.spokenReaction)}</div>
        <button type="button" class="btn btn-secondary btn-sm" data-speak-reaction>🔊 Озвучить</button>
      </div>`
    : '';

  const schemeHtml = questionId
    ? `<div class="scheme-container">
        <div class="scheme-header">
          <span class="scheme-title">📐 Схема для запоминания и доски</span>
          <button class="btn btn-ghost btn-sm" data-zoom-scheme="${questionId}">Увеличить схему</button>
        </div>
        <div data-zoom-scheme="${questionId}">${renderQuestionScheme(questionId)}</div>
      </div>`
    : '';

  return `
    <div class="feedback-panel">
      <div class="feedback-score-row ${tone}">
        <span class="feedback-score-num">${result.score} / ${result.maxScore} баллов</span>
        <span class="feedback-verdict">${escapeHtml(result.verdict || '')}</span>
      </div>

      ${spokenHtml}

      <div class="feedback-grid">
        ${listBlock('good', '✅ Что верно', result.correctPoints)}
        ${listBlock('fix', '🔧 Что подправить', result.corrections)}
        ${listBlock('miss', '📌 Что добавить', result.missedPoints)}
      </div>

      ${result.examinerTip ? `<div class="examiner-tip"><strong>💡 Совет по экзаменатору и доске:</strong> ${formatInline(result.examinerTip)}</div>` : ''}

      ${result.idealSummary ? `<div class="ideal-summary"><span class="ideal-summary-title">📖 Подробный развёрнутый разбор для экзамена</span><div class="rich-content">${renderRichText(result.idealSummary)}</div></div>` : ''}

      ${schemeHtml}

      <div class="followup-box" data-followup-slot="${slotKey}" data-context-title="${escapeHtml(contextTitle)}" data-context-text="${escapeHtml(contextText)}">
        <div class="followup-title">💬 Что-то осталось непонятным? Спроси ИИ-репетитора — объяснит подробно и с примерами</div>
        <div class="followup-messages"></div>
        <form class="followup-form">
          <input type="text" class="input-field" placeholder="Например: объясни этот механизм проще или разбери клинический пример..." required />
          <button type="submit" class="btn btn-primary btn-sm">Спросить</button>
        </form>
      </div>
    </div>
  `;
}

function wireFeedbackInteractions(container, spokenReaction) {
  const speakBtn = container.querySelector('[data-speak-reaction]');
  if (speakBtn && spokenReaction) {
    speakBtn.addEventListener('click', () => speakText(spokenReaction, speakBtn));
    if (voiceAutoSpeak) {
      speakText(spokenReaction, speakBtn);
    }
  }

  const box = container.querySelector('.followup-box');
  if (!box) return;
  const form = box.querySelector('.followup-form');
  const input = form.querySelector('input');
  const messagesEl = box.querySelector('.followup-messages');
  const history = [];

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const q = input.value.trim();
    if (!q) return;
    input.value = '';
    const userDiv = document.createElement('div');
    userDiv.className = 'chat-msg user';
    userDiv.textContent = q;
    messagesEl.appendChild(userDiv);

    const botDiv = document.createElement('div');
    botDiv.className = 'chat-msg assistant';
    botDiv.textContent = 'Готовлю подробное объяснение...';
    messagesEl.appendChild(botDiv);

    try {
      const data = await apiPost('/api/explain', {
        contextTitle: box.dataset.contextTitle,
        contextText: box.dataset.contextText,
        studentQuestion: q,
        history,
        persona: currentPersona
      });
      botDiv.innerHTML = `<div class="rich-content">${renderRichText(data.answer)}</div>`;
      history.push({ role: 'user', content: q }, { role: 'assistant', content: data.answer });
    } catch (err) {
      botDiv.textContent = `Не удалось получить ответ: ${err.message}`;
    }
  });
}

// === TAB 1: EXAM SIMULATOR ===
function drawNewTicket() {
  stopSpeaking();
  ticketCount += 1;
  const q1 = pickRandom(ORAL_QUESTIONS);
  const q2 = pickRandom(ORAL_QUESTIONS, new Set([q1.id]));
  const includeImages = document.getElementById('chk-include-images').checked;
  const problemPool = includeImages
    ? GENETICS_PROBLEMS
    : GENETICS_PROBLEMS.filter(p => !p.image);
  const problem = pickRandom(problemPool);

  currentTicket = {
    q1,
    q2,
    problem,
    scores: { q1: null, q2: null, problem: null }
  };

  document.getElementById('ticket-number').textContent = `Билет №${ticketCount}`;
  updateTicketScoreUI();
  renderExamStack();
}

function updateTicketScoreUI() {
  const { q1, q2, problem } = currentTicket.scores;
  const total = (q1 || 0) + (q2 || 0) + (problem || 0);
  document.getElementById('total-score').textContent = String(total);
  const barTicket = document.getElementById('bar-ticket');
  if (barTicket) barTicket.style.width = `${Math.min(100, total)}%`;

  const summaryEl = document.getElementById('exam-summary');
  if (q1 !== null && q2 !== null && problem !== null) {
    summaryEl.classList.remove('hidden');
    summaryEl.innerHTML = `
      <div class="summary-top">
        <div>
          <div class="card-tag">Итог рубежного контроля</div>
          <h2 style="margin-top:8px;">Твой результат: ${gradeLetter(total)}</h2>
        </div>
        <div class="summary-big-score">${total} / 100</div>
      </div>
      <div class="summary-bars">
        <div class="summary-bar-item">
          <div class="card-points">Устный вопрос №1</div>
          <div class="stat-value" style="margin:4px 0 0">${q1} / 35</div>
        </div>
        <div class="summary-bar-item">
          <div class="card-points">Устный вопрос №2</div>
          <div class="stat-value" style="margin:4px 0 0">${q2} / 35</div>
        </div>
        <div class="summary-bar-item">
          <div class="card-points">Генетическая задача</div>
          <div class="stat-value" style="margin:4px 0 0">${problem} / 30</div>
        </div>
      </div>
      <button class="btn btn-primary" id="btn-summary-next">🎲 Вытянуть следующий билет</button>
    `;
    summaryEl.querySelector('#btn-summary-next').addEventListener('click', () => {
      drawNewTicket();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  } else {
    summaryEl.classList.add('hidden');
  }
}

function createOralCard(slotKey, indexLabel, q) {
  const card = document.createElement('article');
  card.className = 'card';
  card.innerHTML = `
    <div class="card-header">
      <span class="card-tag">${indexLabel} · Вопрос #${q.id} из 27</span>
      <span class="card-points">Максимум: 35 баллов</span>
    </div>
    <h3 class="card-title">${escapeHtml(q.title)}</h3>
    <div class="answer-area">
      <textarea class="answer-textarea" id="input-${slotKey}" placeholder="Объясни вопрос своими словами — можно надиктовать голосом или написать, как на рубежке..."></textarea>
      <div class="answer-actions">
        <div class="answer-actions-left">
          <button type="button" class="btn btn-mic btn-sm" data-mic="${slotKey}">🎙️ Ответить голосом</button>
          <button type="button" class="btn btn-ghost btn-sm" data-peek-scheme="${q.id}">📐 Схема</button>
        </div>
        <div class="answer-actions-right">
          <button type="button" class="btn btn-primary" data-submit="${slotKey}">Проверить с ИИ</button>
        </div>
      </div>
    </div>
    <div class="result-slot" id="result-${slotKey}"></div>
  `;

  const textarea = card.querySelector(`#input-${slotKey}`);
  const micBtn = card.querySelector(`[data-mic="${slotKey}"]`);
  const submitBtn = card.querySelector(`[data-submit="${slotKey}"]`);
  const peekBtn = card.querySelector(`[data-peek-scheme="${q.id}"]`);
  const resultSlot = card.querySelector(`#result-${slotKey}`);

  micBtn.addEventListener('click', () => toggleVoiceInput(micBtn, textarea));
  peekBtn.addEventListener('click', () => openZoom(renderQuestionScheme(q.id)));

  submitBtn.addEventListener('click', async () => {
    const answer = textarea.value.trim();
    if (!answer) {
      textarea.focus();
      return;
    }
    if (activeRecognition) {
      activeRecognition.stop();
    }
    submitBtn.disabled = true;
    submitBtn.textContent = 'Проверяю и готовлю разбор...';
    try {
      const data = await apiPost('/api/evaluate-oral', {
        question: q.title,
        keyPoints: q.keyPoints,
        boardTip: q.boardTip,
        studentAnswer: answer,
        persona: currentPersona
      });
      currentTicket.scores[slotKey] = data.score;
      recordAttempt({ questionId: q.id, score: data.score, maxScore: 35 });
      updateTicketScoreUI();
      resultSlot.innerHTML = renderFeedbackHTML(data, {
        questionId: q.id,
        slotKey,
        contextTitle: q.title,
        contextText: q.keyPoints.join(' ')
      });
      wireFeedbackInteractions(resultSlot, data.spokenReaction);
    } catch (err) {
      resultSlot.innerHTML = `<div class="examiner-tip" style="border-left-color:var(--crimson)">Ошибка проверки: ${escapeHtml(err.message)}</div>`;
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Проверить ещё раз';
    }
  });

  return card;
}

function createProblemCard(prob, { isExam = true } = {}) {
  const card = document.createElement('article');
  card.className = 'card';
  const tagClass = prob.source.includes('вариация') ? 'tag-variant' : 'tag-problem';
  const imgHtml = prob.image
    ? `<div class="problem-image-wrap">
        <img src="${prob.image}" alt="${escapeHtml(prob.title)}" loading="lazy" decoding="async" data-zoom-img="${prob.image}" />
        <div class="image-hint">Нажми на картинку, чтобы открыть крупнее</div>
      </div>`
    : '';

  card.innerHTML = `
    <div class="card-header">
      <span class="card-tag ${tagClass}">${isExam ? 'Генетическая задача' : escapeHtml(prob.category)} · ${escapeHtml(prob.source)}</span>
      <span class="card-points">${isExam ? 'Максимум: 30 баллов' : 'Тренировка'}</span>
    </div>
    <h3 class="card-title">${escapeHtml(prob.title)}</h3>
    <p class="problem-text">${escapeHtml(prob.text)}</p>
    ${imgHtml}
    <div class="answer-area">
      <textarea class="answer-textarea" placeholder="Напиши решение: обозначения аллелей, генотипы, гаметы, тип наследования, формулу кариограммы или расчёт вероятности..."></textarea>
      <div class="answer-actions">
        <div class="answer-actions-left">
          <button type="button" class="btn btn-mic btn-sm">🎙️ Надиктовать</button>
          <button type="button" class="btn btn-ghost btn-sm" data-toggle-sol>Эталонное решение</button>
          ${!isExam ? `<button type="button" class="btn btn-ghost btn-sm" data-gen-var>✨ Сгенерировать похожую</button>` : ''}
        </div>
        <div class="answer-actions-right">
          <button type="button" class="btn btn-primary" data-submit-prob>Проверить решение</button>
        </div>
      </div>
    </div>
    <div class="solution-box hidden"></div>
    <div class="result-slot"></div>
  `;

  const textarea = card.querySelector('textarea');
  const micBtn = card.querySelector('.btn-mic');
  const solBtn = card.querySelector('[data-toggle-sol]');
  const solBox = card.querySelector('.solution-box');
  const submitBtn = card.querySelector('[data-submit-prob]');
  const resultSlot = card.querySelector('.result-slot');
  const genBtn = card.querySelector('[data-gen-var]');

  micBtn.addEventListener('click', () => toggleVoiceInput(micBtn, textarea));
  solBtn.addEventListener('click', () => {
    solBox.textContent = prob.solution;
    solBox.classList.toggle('hidden');
    solBtn.textContent = solBox.classList.contains('hidden') ? 'Эталонное решение' : 'Скрыть решение';
  });

  submitBtn.addEventListener('click', async () => {
    const answer = textarea.value.trim();
    if (!answer) {
      textarea.focus();
      return;
    }
    if (activeRecognition) {
      activeRecognition.stop();
    }
    submitBtn.disabled = true;
    submitBtn.textContent = 'Проверяю решение...';
    try {
      const data = await apiPost('/api/evaluate-problem', {
        title: prob.title,
        problemText: prob.text,
        rubric: prob.rubric,
        referenceSolution: prob.solution,
        studentAnswer: answer,
        persona: currentPersona
      });
      recordAttempt({ problemId: prob.id, score: data.score, maxScore: 30 });
      if (isExam) {
        currentTicket.scores.problem = data.score;
        updateTicketScoreUI();
      }
      resultSlot.innerHTML = renderFeedbackHTML(data, {
        questionId: null,
        slotKey: isExam ? 'problem' : prob.id,
        contextTitle: prob.title,
        contextText: `${prob.text}\nРешение: ${prob.solution}`
      });
      wireFeedbackInteractions(resultSlot, data.spokenReaction);
    } catch (err) {
      resultSlot.innerHTML = `<div class="examiner-tip" style="border-left-color:var(--crimson)">Ошибка проверки: ${escapeHtml(err.message)}</div>`;
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Проверить ещё раз';
    }
  });

  if (genBtn) {
    genBtn.addEventListener('click', async () => {
      genBtn.disabled = true;
      genBtn.textContent = 'Генерирую...';
      try {
        const variant = await apiPost('/api/generate-variant', {
          category: prob.category,
          baseTitle: prob.title,
          baseText: prob.text
        });
        const variantCard = createProblemCard(variant, { isExam: false });
        card.insertAdjacentElement('afterend', variantCard);
        variantCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch (err) {
        alert(`Не удалось сгенерировать задачу: ${err.message}`);
      } finally {
        genBtn.disabled = false;
        genBtn.textContent = '✨ Сгенерировать похожую';
      }
    });
  }

  return card;
}

function renderExamStack() {
  const stack = document.getElementById('exam-stack');
  const frag = document.createDocumentFragment();
  frag.appendChild(createOralCard('q1', 'Устный вопрос 1', currentTicket.q1));
  frag.appendChild(createOralCard('q2', 'Устный вопрос 2', currentTicket.q2));
  frag.appendChild(createProblemCard(currentTicket.problem, { isExam: true }));
  stack.replaceChildren(frag);
}

document.getElementById('btn-new-ticket').addEventListener('click', drawNewTicket);
document.getElementById('btn-go-schemes').addEventListener('click', () => switchTab('questions'));
document.getElementById('btn-swap-variant').addEventListener('click', async e => {
  const btn = e.currentTarget;
  btn.disabled = true;
  btn.textContent = 'Генерирую вариацию...';
  try {
    const base = currentTicket.problem;
    const variant = await apiPost('/api/generate-variant', {
      category: base.category,
      baseTitle: base.title,
      baseText: base.text
    });
    currentTicket.problem = variant;
    currentTicket.scores.problem = null;
    updateTicketScoreUI();
    renderExamStack();
  } catch (err) {
    alert(`Не удалось сгенерировать вариацию: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = '✨ Заменить задачу на ИИ-вариацию';
  }
});

// === TAB 2: ALL 27 QUESTIONS & SCHEMES ===
function renderQuestionsTab() {
  const sections = ['Все', ...new Set(ORAL_QUESTIONS.map(q => q.section))];
  const filtersEl = document.getElementById('question-filters');
  filtersEl.innerHTML = sections
    .map(sec => `<button class="filter-pill ${sec === activeQuestionSection ? 'active' : ''}" data-sec="${escapeHtml(sec)}">${escapeHtml(sec)}</button>`)
    .join('');

  filtersEl.querySelectorAll('.filter-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      activeQuestionSection = btn.dataset.sec;
      renderQuestionsTab();
    });
  });

  const qLower = questionSearchQuery.toLowerCase();
  const filtered = ORAL_QUESTIONS.filter(q => {
    const matchSec = activeQuestionSection === 'Все' || q.section === activeQuestionSection;
    const matchSearch =
      !qLower ||
      q.title.toLowerCase().includes(qLower) ||
      q.keyPoints.some(kp => kp.toLowerCase().includes(qLower));
    return matchSec && matchSearch;
  });

  const listEl = document.getElementById('questions-list');
  const frag = document.createDocumentFragment();

  for (const q of filtered) {
    const card = document.createElement('article');
    card.className = 'card';
    card.innerHTML = `
      <div class="card-header">
        <span class="card-tag">Вопрос №${q.id} · ${escapeHtml(q.section)}</span>
        <div class="study-actions-row">
          <button class="btn btn-ghost btn-sm" data-deep-notes="${q.id}">📖 Подробный конспект (ИИ)</button>
          <button class="btn btn-secondary btn-sm" data-practice-q="${q.id}">Потренировать ответ</button>
        </div>
      </div>
      <h3 class="card-title">${escapeHtml(q.title)}</h3>
      <div class="scheme-container">
        <div class="scheme-header">
          <span class="scheme-title">📐 Схема для доски</span>
          <button class="btn btn-ghost btn-sm" data-zoom-scheme="${q.id}">На весь экран</button>
        </div>
        <div data-zoom-scheme="${q.id}">${renderQuestionScheme(q.id)}</div>
      </div>
      <ul class="key-points-list">
        ${q.keyPoints.map(kp => `<li>${escapeHtml(kp)}</li>`).join('')}
      </ul>
      <div class="examiner-tip"><strong>💡 Что рисовать экзаменатору:</strong> ${escapeHtml(q.boardTip)}</div>
      <div class="deep-notes-box hidden"></div>
      <div class="practice-drawer hidden"></div>
    `;

    const notesBtn = card.querySelector(`[data-deep-notes="${q.id}"]`);
    const notesBox = card.querySelector('.deep-notes-box');
    notesBtn.addEventListener('click', async () => {
      if (!notesBox.classList.contains('hidden')) {
        notesBox.classList.add('hidden');
        notesBtn.textContent = '📖 Подробный конспект (ИИ)';
        return;
      }
      if (deepNotesCache.has(q.id)) {
        notesBox.innerHTML = `<div class="rich-content">${renderRichText(deepNotesCache.get(q.id))}</div>`;
        notesBox.classList.remove('hidden');
        notesBtn.textContent = 'Скрыть конспект';
        return;
      }
      notesBtn.disabled = true;
      notesBtn.textContent = 'Пишу конспект...';
      try {
        const data = await apiPost('/api/deep-notes', {
          question: q.title,
          keyPoints: q.keyPoints,
          boardTip: q.boardTip
        });
        deepNotesCache.set(q.id, data.notes);
        notesBox.innerHTML = `<div class="rich-content">${renderRichText(data.notes)}</div>`;
        notesBox.classList.remove('hidden');
        notesBtn.textContent = 'Скрыть конспект';
      } catch (err) {
        alert(`Не удалось загрузить конспект: ${err.message}`);
        notesBtn.textContent = '📖 Подробный конспект (ИИ)';
      } finally {
        notesBtn.disabled = false;
      }
    });

    const practiceBtn = card.querySelector(`[data-practice-q="${q.id}"]`);
    const drawer = card.querySelector('.practice-drawer');
    practiceBtn.addEventListener('click', () => {
      if (!drawer.classList.contains('hidden')) {
        drawer.classList.add('hidden');
        return;
      }
      drawer.classList.remove('hidden');
      if (!drawer.dataset.ready) {
        drawer.dataset.ready = '1';
        drawer.innerHTML = `
          <div class="answer-area">
            <textarea class="answer-textarea" placeholder="Попробуй рассказать вопрос #${q.id} по памяти (можно голосом)..."></textarea>
            <div class="answer-actions">
              <button type="button" class="btn btn-mic btn-sm">🎙️ Ответить голосом</button>
              <button type="button" class="btn btn-primary btn-sm">Проверить с ИИ</button>
            </div>
          </div>
          <div class="result-slot"></div>
        `;
        const ta = drawer.querySelector('textarea');
        const mic = drawer.querySelector('.btn-mic');
        const sub = drawer.querySelector('.btn-primary');
        const slot = drawer.querySelector('.result-slot');
        mic.addEventListener('click', () => toggleVoiceInput(mic, ta));
        sub.addEventListener('click', async () => {
          if (!ta.value.trim()) return ta.focus();
          sub.disabled = true;
          sub.textContent = 'Проверяю...';
          try {
            const data = await apiPost('/api/evaluate-oral', {
              question: q.title,
              keyPoints: q.keyPoints,
              boardTip: q.boardTip,
              studentAnswer: ta.value.trim(),
              persona: currentPersona
            });
            recordAttempt({ questionId: q.id, score: data.score, maxScore: 35 });
            slot.innerHTML = renderFeedbackHTML(data, {
              questionId: null,
              slotKey: `study_${q.id}`,
              contextTitle: q.title,
              contextText: q.keyPoints.join(' ')
            });
            wireFeedbackInteractions(slot, data.spokenReaction);
          } catch (err) {
            slot.innerHTML = `<div class="examiner-tip">${escapeHtml(err.message)}</div>`;
          } finally {
            sub.disabled = false;
            sub.textContent = 'Проверить ещё раз';
          }
        });
      }
    });

    frag.appendChild(card);
  }
  listEl.replaceChildren(frag);
}

let searchTimer = null;
document.getElementById('question-search').addEventListener('input', e => {
  questionSearchQuery = e.target.value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    if (questionsRendered) renderQuestionsTab();
  }, 150);
});

// === TAB 3: PROBLEMS BANK ===
function renderProblemsTab() {
  const categories = ['Все', ...new Set(GENETICS_PROBLEMS.map(p => p.category))];
  const filtersEl = document.getElementById('problem-filters');
  filtersEl.innerHTML = categories
    .map(cat => {
      const count = cat === 'Все' ? GENETICS_PROBLEMS.length : GENETICS_PROBLEMS.filter(p => p.category === cat).length;
      return `<button class="filter-pill ${cat === activeProblemCategory ? 'active' : ''}" data-cat="${escapeHtml(cat)}">${escapeHtml(cat)} (${count})</button>`;
    })
    .join('');

  filtersEl.querySelectorAll('.filter-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      activeProblemCategory = btn.dataset.cat;
      renderProblemsTab();
    });
  });

  const listEl = document.getElementById('problems-list');
  const frag = document.createDocumentFragment();
  const filtered = GENETICS_PROBLEMS.filter(p => activeProblemCategory === 'Все' || p.category === activeProblemCategory);
  for (const prob of filtered) {
    frag.appendChild(createProblemCard(prob, { isExam: false }));
  }
  listEl.replaceChildren(frag);
}

// === Global Click Delegation for Zoom ===
document.addEventListener('click', e => {
  const schemeTarget = e.target.closest('[data-zoom-scheme]');
  if (schemeTarget) {
    const id = Number(schemeTarget.dataset.zoomScheme);
    openZoom(renderQuestionScheme(id));
    return;
  }
  const imgTarget = e.target.closest('[data-zoom-img]');
  if (imgTarget) {
    openZoom(`<img src="${imgTarget.dataset.zoomImg}" alt="Увеличенное изображение" />`);
  }
});

// === Tabs ===
document.querySelectorAll('.nav-btn').forEach(btn => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

// === Init (fast initial load: only active tab renders immediately) ===
initHeaderControls();
renderStatsUI();
checkHealth();
drawNewTicket();
