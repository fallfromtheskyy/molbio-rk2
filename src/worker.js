/**
 * Cloudflare Worker backend for MolBio RK 2 Exam Simulator
 * Uses Cloudflare Workers AI binding (env.AI) so classmates need zero API keys.
 */

const PRIMARY_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const FALLBACK_MODEL = '@cf/meta/llama-3.1-8b-instruct';

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

/**
 * Escapes raw newlines/tabs inside JSON string literals so JSON.parse succeeds
 * even when an LLM outputs multi-line prose inside a JSON string field.
 */
function sanitizeJsonStringLiterals(str) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === '\\') {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\r') {
        out += '';
      } else if (ch === '\t') {
        out += '\\t';
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') inString = true;
      out += ch;
    }
  }
  return out;
}

/**
 * Attempts to repair truncated JSON (e.g., if max_tokens cut off the last few chars)
 * by closing an unclosed string and balancing brackets/braces.
 */
function closeTruncatedJson(str) {
  let s = str.trim().replace(/,\s*$/, '');
  let inString = false;
  let escaped = false;
  const stack = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
    } else {
      if (ch === '"') inString = true;
      else if (ch === '{') stack.push('}');
      else if (ch === '[') stack.push(']');
      else if ((ch === '}' || ch === ']') && stack.length) stack.pop();
    }
  }
  if (inString) s += '"';
  s = s.replace(/,\s*$/, '');
  while (stack.length) s += stack.pop();
  return s;
}

function extractJson(text) {
  if (!text) return null;
  if (typeof text === 'object') return text;
  if (typeof text !== 'string') return null;

  // Strip ```json ... ``` fences (even if closing fence is missing)
  let candidate = text.trim();
  candidate = candidate.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

  const start = candidate.indexOf('{');
  if (start === -1) return null;
  const end = candidate.lastIndexOf('}');
  const sliced = end > start ? candidate.slice(start, end + 1) : candidate.slice(start);

  // Attempt 1: direct parse
  try {
    return JSON.parse(sliced);
  } catch {}

  // Attempt 2: sanitize literal newlines/tabs inside string values
  const sanitized = sanitizeJsonStringLiterals(sliced);
  try {
    return JSON.parse(sanitized);
  } catch {}

  // Attempt 3: remove trailing commas before } or ]
  const noTrailing = sanitized.replace(/,\s*([}\]])/g, '$1');
  try {
    return JSON.parse(noTrailing);
  } catch {}

  // Attempt 4: repair truncated JSON
  try {
    return JSON.parse(closeTruncatedJson(noTrailing));
  } catch {}

  return null;
}

async function callAI(env, messages, { maxTokens = 2600, temperature = 0.25, jsonMode = false } = {}) {
  if (!env.AI) {
    throw new Error('Workers AI binding (env.AI) is not configured.');
  }
  const models = [PRIMARY_MODEL, FALLBACK_MODEL];
  let lastError = null;
  for (const model of models) {
    try {
      const payload = {
        messages,
        max_tokens: maxTokens,
        temperature
      };
      if (jsonMode) {
        payload.response_format = { type: 'json_object' };
      }
      const res = await env.AI.run(model, payload);
      const raw = res?.response ?? res?.choices?.[0]?.message?.content ?? res;
      if (raw) return raw;
    } catch (err) {
      // Retry without response_format if a model rejects json_object
      if (jsonMode) {
        try {
          const res = await env.AI.run(model, {
            messages,
            max_tokens: maxTokens,
            temperature
          });
          const raw = res?.response ?? res?.choices?.[0]?.message?.content ?? res;
          if (raw) return raw;
        } catch (err2) {
          lastError = err2;
        }
      } else {
        lastError = err;
      }
      console.error(JSON.stringify({ event: 'ai_model_error', model, error: String(lastError || err) }));
    }
  }
  throw lastError || new Error('Workers AI returned empty response');
}

function clampScore(val, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(max, Math.round(n)));
}

function verdictFromRatio(score, max) {
  const pct = (score / max) * 100;
  if (pct >= 90) return 'Отлично (A)';
  if (pct >= 75) return 'Хорошо (B)';
  if (pct >= 60) return 'Удовлетворительно (C)';
  if (pct >= 50) return 'Пороговый уровень (D)';
  return 'Нужно повторить (F)';
}

function buildFallbackSummary(keyPoints, boardTip) {
  const pts = (keyPoints || []).map((p, i) => `${i + 1}. ${p}`).join('\n');
  return `### Ключевые положения для ответа\n${pts}\n\n### Что нарисовать на доске\n${boardTip || 'Опорную схему по ключевым терминам и примерам.'}`;
}

function personaDirective(persona) {
  if (persona === 'roast') {
    return `СТИЛЬ ОБЩЕНИЯ: ты — харизматичный, дерзкий и очень смешной препод-медик в режиме «прожарки» (студенческий сленг, острый сарказм, подколы, экспрессия, но БЕЗ грязных оскорблений и цензурных блокировок — в духе «Брат, ты серьёзно перепутал Дауна с Тёрнером?!», «Ну всё, пациент не выжил, собирайся!»).
При этом оценка по баллам остаётся честной, а медицинские факты в разборе — 100% точными и подробными!`;
  }
  return `СТИЛЬ ОБЩЕНИЯ: ты — опытный, доброжелательный и требовательный преподаватель медицинского вуза. Говоришь чётко, уважительно, структурно и поддерживающе.`;
}

async function handleEvaluateOral(request, env) {
  const body = await request.json();
  const { question, keyPoints = [], boardTip = '', studentAnswer = '', persona = 'normal' } = body || {};

  if (!question || !studentAnswer.trim()) {
    return jsonResponse({ error: 'Нужен текст вопроса и ответ студента.' }, 400);
  }

  const systemPrompt = `Ты проверяешь устный ответ студента на рубежном контроле №2 по молекулярной биологии и медицинской генетике (шкала 0–35 баллов).
${personaDirective(persona)}
Учитывай, что ответ мог быть надиктован голосом (оценивай медицинский смысл, а не опечатки).

ВАЖНО: верни ТОЛЬКО чистый валидный JSON-объект (без \`\`\`json и без пояснений вне JSON). Внутри строковых значений JSON используй \\n для переносов строк и ёлочки «» вместо двойных кавычек.
Схема JSON:
{
  "score": number (целое число от 0 до 35),
  "spokenReaction": string (2-4 живых предложения для озвучки голосом вслух: твоя яркая устная реакция на ответ студента в заданном стиле, упоминание балла и главный вывод — без markdown-символов и без эмодзи),
  "correctPoints": string[] (2-4 пункта: что студент объяснил правильно),
  "corrections": string[] (0-4 пункта: где именно ошибка или неточность и как правильно),
  "missedPoints": string[] (0-5 пунктов: важные термины, механизмы, гены, формулы или клинические примеры, которые стоит добавить),
  "examinerTip": string (2-3 предложения: на чём ловит экзаменатор и что нарисовать на доске),
  "idealSummary": string (ОБЪЁМНЫЙ структурированный эталонный ответ: используй заголовки вида ### 1. Определение и суть, ### 2. Механизм и закономерности, ### 3. Клинические примеры и диагностика, ### 4. Как запомнить для доски — с маркированными списками и выделением **ключевых терминов**)
}`;

  const userPrompt = `Вопрос РК 2: ${question}

Эталонные ключевые пункты (ориентир для проверки):
${keyPoints.map((p, i) => `${i + 1}. ${p}`).join('\n')}

Совет по схеме: ${boardTip}

Ответ студента:
"""
${studentAnswer.trim()}
"""

Оцени ответ объективно от 0 до 35 баллов и дай максимально подробный, понятный, структурированный разбор. Верни только чистый JSON.`;

  const raw = await callAI(env, [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt }
  ], { maxTokens: 2800, temperature: persona === 'roast' ? 0.45 : 0.25, jsonMode: true });

  const parsed = extractJson(raw);
  if (!parsed) {
    return jsonResponse({
      score: 12,
      maxScore: 35,
      verdict: verdictFromRatio(12, 35),
      spokenReaction: persona === 'roast'
        ? 'Так, ответ принял, но давай по-честному: пробелов хватает. Смотри разбор на экране и запоминай схему!'
        : 'Ответ принят. Ниже приведён подробный эталонный разбор вопроса и схема для доски.',
      correctPoints: ['Ответ принят — ниже приведён подробный эталонный разбор вопроса.'],
      corrections: [],
      missedPoints: keyPoints.slice(0, 4),
      examinerTip: boardTip || 'Обязательно подкрепляй устный ответ схемой на доске.',
      idealSummary: buildFallbackSummary(keyPoints, boardTip)
    });
  }

  const score = clampScore(parsed.score, 35);
  return jsonResponse({
    score,
    maxScore: 35,
    verdict: verdictFromRatio(score, 35),
    spokenReaction: parsed.spokenReaction || `Ставлю ${score} из 35 баллов. Посмотри разбор и схему ниже.`,
    correctPoints: Array.isArray(parsed.correctPoints) ? parsed.correctPoints : [],
    corrections: Array.isArray(parsed.corrections) ? parsed.corrections : [],
    missedPoints: Array.isArray(parsed.missedPoints) ? parsed.missedPoints : [],
    examinerTip: parsed.examinerTip || boardTip,
    idealSummary: parsed.idealSummary || buildFallbackSummary(keyPoints, boardTip)
  });
}

async function handleEvaluateProblem(request, env) {
  const body = await request.json();
  const { title = '', problemText = '', rubric = [], referenceSolution = '', studentAnswer = '', persona = 'normal' } = body || {};

  if (!problemText || !studentAnswer.trim()) {
    return jsonResponse({ error: 'Нужно условие задачи и решение студента.' }, 400);
  }

  const systemPrompt = `Ты проверяешь генетическую задачу на рубежном контроле №2 (максимум 30 баллов).
${personaDirective(persona)}
Сравни решение студента с эталоном. Дай ПОДРОБНЫЙ, ПОШАГОВЫЙ разбор: проверь обозначения аллелей, генотипы родителей (P), гаметы (G), вероятности, формулы кариограмм или логику родословной.

ВАЖНО: верни ТОЛЬКО чистый валидный JSON-объект (без \`\`\`json и без текста вне JSON). Внутри строк используй \\n для переносов и кавычки «».
Схема JSON:
{
  "score": number (целое число от 0 до 30),
  "spokenReaction": string (2-3 живых предложения для озвучки голосом вслух в заданном стиле, без markdown и без эмодзи),
  "correctPoints": string[] (какие шаги выполнены верно),
  "corrections": string[] (конкретные ошибки в генотипах, расчётах, формуле или типе наследования + правильный ход мысли),
  "missedPoints": string[] (что не дописано для полного балла),
  "examinerTip": string (2-3 предложения: как оформить решение у доски и на чём часто ошибаются),
  "idealSummary": string (подробное пошаговое решение с заголовками ### Шаг 1, ### Шаг 2 и **финальным ответом**)
}`;

  const userPrompt = `Задача: ${title}
Условие:
${problemText}

Критерии проверки:
${rubric.map((r, i) => `${i + 1}. ${r}`).join('\n')}

Эталонное решение:
${referenceSolution}

Решение студента:
"""
${studentAnswer.trim()}
"""

Оцени решение от 0 до 30 баллов и дай подробнейшее объяснение. Верни только чистый JSON.`;

  const raw = await callAI(env, [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt }
  ], { maxTokens: 2500, temperature: persona === 'roast' ? 0.45 : 0.25, jsonMode: true });

  const parsed = extractJson(raw);
  if (!parsed) {
    return jsonResponse({
      score: 12,
      maxScore: 30,
      verdict: verdictFromRatio(12, 30),
      spokenReaction: persona === 'roast'
        ? 'Так, давай сверим твои расчёты с эталоном — ниже всё разложено по шагам!'
        : 'Решение принято. Сверь свои шаги с подробным эталонным решением ниже.',
      correctPoints: ['Решение принято — сверь свои шаги с подробным эталонным решением ниже.'],
      corrections: [],
      missedPoints: rubric.slice(0, 3),
      examinerTip: 'Обязательно записывай обозначения аллелей, генотипы родителей (P), гаметы (G) и итоговый ответ.',
      idealSummary: referenceSolution
    });
  }

  const score = clampScore(parsed.score, 30);
  return jsonResponse({
    score,
    maxScore: 30,
    verdict: verdictFromRatio(score, 30),
    spokenReaction: parsed.spokenReaction || `Ставлю ${score} из 30 баллов за задачу. Разбор уже на экране.`,
    correctPoints: Array.isArray(parsed.correctPoints) ? parsed.correctPoints : [],
    corrections: Array.isArray(parsed.corrections) ? parsed.corrections : [],
    missedPoints: Array.isArray(parsed.missedPoints) ? parsed.missedPoints : [],
    examinerTip: parsed.examinerTip || 'Пиши схему скрещивания (P, G, F1) чётко и доводи ответ до дроби или процентов.',
    idealSummary: parsed.idealSummary || referenceSolution
  });
}

async function handleExplain(request, env) {
  const body = await request.json();
  const { contextTitle = '', contextText = '', studentQuestion = '', history = [], persona = 'normal' } = body || {};

  if (!studentQuestion.trim()) {
    return jsonResponse({ error: 'Напиши вопрос для ИИ-репетитора.' }, 400);
  }

  const messages = [
    {
      role: 'system',
      content: `Ты — репетитор по молекулярной биологии и медицинской генетике для студентов-медиков (подготовка к РК 2).
${personaDirective(persona)}
Давай ПОДРОБНЫЕ, ОБЪЁМНЫЕ и красиво структурированные объяснения:
1. Сначала простыми словами и с живой аналогией объясни суть.
2. Затем раскрой молекулярный/генетический механизм шаг за шагом.
3. Приведи 2–3 конкретных клинических примера (с генами, кариотипами или цифрами).
4. В конце дай короткую мнемонику или правило, чтобы легко вспомнить на экзамене.
Используй подзаголовки ###, маркированные списки и выделение **ключевых терминов**. Не используй JSON или блоки кода. Отвечай на русском языке.

Текущая тема/вопрос: ${contextTitle}
Контекст: ${contextText}`
    }
  ];

  for (const item of history.slice(-6)) {
    if (item?.role === 'user' || item?.role === 'assistant') {
      messages.push({ role: item.role, content: String(item.content || '') });
    }
  }
  messages.push({ role: 'user', content: studentQuestion.trim() });

  const reply = await callAI(env, messages, { maxTokens: 1800, temperature: persona === 'roast' ? 0.5 : 0.35, jsonMode: false });
  return jsonResponse({ answer: String(reply).trim() });
}

async function handleDeepNotes(request, env) {
  const body = await request.json();
  const { question = '', keyPoints = [], boardTip = '' } = body || {};

  if (!question) {
    return jsonResponse({ error: 'Не указан вопрос.' }, 400);
  }

  const messages = [
    {
      role: 'system',
      content: `Ты — автор лучшего конспекта по молекулярной биологии и медицинской генетике для студентов-медиков (РК 2).
Напиши ПОЛНЫЙ, ОБЪЁМНЫЙ и идеально структурированный конспект для устного ответа на 35/35 баллов:
### 📌 Определение и главный смысл
### 🧬 Механизм и закономерности (по шагам)
### 📋 Классификация, типы и формулы
### 🏥 Клинические примеры (болезни, гены, кариотипы, диагностика)
### ✏️ Что нарисовать экзаменатору на доске
### ⚠️ Частые каверзные вопросы экзаменатора (с ответами)

Используй маркированные списки и выделение **жирным** для ключевых терминов. Не используй JSON и блоки кода. На русском языке.`
    },
    {
      role: 'user',
      content: `Вопрос РК 2: ${question}\n\nОбязательные опорные пункты:\n${keyPoints.map((p, i) => `${i + 1}. ${p}`).join('\n')}\n\nРекомендация по схеме: ${boardTip}`
    }
  ];

  const notes = await callAI(env, messages, { maxTokens: 2400, temperature: 0.3, jsonMode: false });
  return jsonResponse({ notes: String(notes).trim() });
}

async function handleGenerateVariant(request, env) {
  const body = await request.json();
  const { category = 'Классическая генетика', baseTitle = '', baseText = '' } = body || {};

  const systemPrompt = `Ты — преподаватель медицинской генетики. Составь НОВУЮ тренировочную задачу для рубежного контроля №2, похожую по типу и уровню сложности на исходную, но с изменённым сюжетом, признаками, генотипами или цифрами.
Задача должна быть 100% математически и генетически корректной, полностью самодостаточной в текстовом виде.
ВАЖНО: верни ТОЛЬКО чистый валидный JSON-объект (без \`\`\`json). Внутри строк используй \\n для переносов и кавычки «».
{
  "title": string,
  "text": string,
  "rubric": string[],
  "solution": string
}`;

  const userPrompt = `Категория: ${category}
Исходная задача («${baseTitle}»):
${baseText}

Придумай новую задачу-аналог с другими признаками/числами/формулировкой. Верни только чистый JSON.`;

  const raw = await callAI(env, [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt }
  ], { maxTokens: 1600, temperature: 0.65, jsonMode: true });

  const parsed = extractJson(raw);
  if (!parsed || !parsed.text) {
    return jsonResponse({ error: 'Не удалось сгенерировать вариацию, попробуй ещё раз.' }, 502);
  }

  return jsonResponse({
    id: `var_${crypto.randomUUID().slice(0, 8)}`,
    category,
    source: 'ИИ-вариация для РК 2',
    title: parsed.title || `Вариация: ${baseTitle}`,
    text: parsed.text,
    image: null,
    rubric: Array.isArray(parsed.rubric) ? parsed.rubric : [],
    solution: parsed.solution || ''
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/health') {
      return jsonResponse({
        ok: true,
        ai: Boolean(env.AI),
        model: PRIMARY_MODEL
      });
    }

    if (url.pathname.startsWith('/api/')) {
      if (request.method !== 'POST') {
        return jsonResponse({ error: 'Method Not Allowed' }, 405);
      }
      try {
        if (url.pathname === '/api/evaluate-oral') {
          return await handleEvaluateOral(request, env);
        }
        if (url.pathname === '/api/evaluate-problem') {
          return await handleEvaluateProblem(request, env);
        }
        if (url.pathname === '/api/explain') {
          return await handleExplain(request, env);
        }
        if (url.pathname === '/api/deep-notes') {
          return await handleDeepNotes(request, env);
        }
        if (url.pathname === '/api/generate-variant') {
          return await handleGenerateVariant(request, env);
        }
        return jsonResponse({ error: 'Not Found' }, 404);
      } catch (err) {
        console.error(JSON.stringify({ event: 'api_error', path: url.pathname, error: String(err) }));
        return jsonResponse(
          { error: 'Ошибка при обращении к ИИ. Попробуй повторить запрос через пару секунд.' },
          500
        );
      }
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Static assets binding not configured.', { status: 404 });
  }
};
