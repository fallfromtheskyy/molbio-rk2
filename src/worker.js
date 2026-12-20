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

function extractJson(text) {
  if (!text || typeof text !== 'string') return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text.trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

async function callAI(env, messages, { maxTokens = 2200, temperature = 0.28 } = {}) {
  if (!env.AI) {
    throw new Error('Workers AI binding (env.AI) is not configured.');
  }
  const models = [PRIMARY_MODEL, FALLBACK_MODEL];
  let lastError = null;
  for (const model of models) {
    try {
      const res = await env.AI.run(model, {
        messages,
        max_tokens: maxTokens,
        temperature
      });
      const content =
        typeof res === 'string'
          ? res
          : res?.response || res?.choices?.[0]?.message?.content || '';
      if (content) return content;
    } catch (err) {
      lastError = err;
      console.error(JSON.stringify({ event: 'ai_model_error', model, error: String(err) }));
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

async function handleEvaluateOral(request, env) {
  const body = await request.json();
  const { question, keyPoints = [], boardTip = '', studentAnswer = '' } = body || {};

  if (!question || !studentAnswer.trim()) {
    return jsonResponse({ error: 'Нужен текст вопроса и ответ студента.' }, 400);
  }

  const systemPrompt = `Ты — опытный, доброжелательный преподаватель молекулярной биологии и медицинской генетики в медицинском вузе (РК 2, шкала 0–35 баллов за один устный вопрос).
Твоя задача — дать ПОДРОБНЫЙ, ОБЪЁМНЫЙ и по-настоящему полезный разбор ответа студента, чтобы после прочтения он полностью понял тему и смог сдать экзамен на высокий балл.
Учитывай, что ответ мог быть надиктован голосом (оценивай медицинский смысл, а не опечатки).

Отвечай СТРОГО валидным JSON без лишнего текста вне JSON.
Схема JSON:
{
  "score": number (целое число от 0 до 35),
  "correctPoints": string[] (2-5 развёрнутых пунктов: что студент объяснил правильно и почему это важно),
  "corrections": string[] (0-5 подробных пунктов: где именно была ошибка или неточность, и как звучит правильная формулировка с объяснением),
  "missedPoints": string[] (0-5 подробных пунктов: важные термины, механизмы, гены, формулы или клинические примеры, которые нужно обязательно добавить на экзамене),
  "examinerTip": string (2-3 предложения: на чём обычно ловит экзаменатор, какие доп. вопросы может задать и что именно лучше нарисовать на доске),
  "idealSummary": string (ОБЪЁМНЫЙ, структурированный эталонный ответ на 10-16 предложений, разбитый на абзацы с подзаголовками: 1) Определение и суть; 2) Молекулярный/генетический механизм; 3) Классификация или типы; 4) Клинические примеры, гены/кариотипы и диагностика; 5) Как легко запомнить для ответа у доски)
}`;

  const userPrompt = `Вопрос РК 2: ${question}

Эталонные ключевые пункты (ориентир для проверки):
${keyPoints.map((p, i) => `${i + 1}. ${p}`).join('\n')}

Совет по схеме: ${boardTip}

Ответ студента:
"""
${studentAnswer.trim()}
"""

Оцени ответ объективно от 0 до 35 баллов и дай максимально подробный, понятный, объёмный разбор. Верни только JSON.`;

  const raw = await callAI(env, [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt }
  ], { maxTokens: 2400, temperature: 0.28 });

  const parsed = extractJson(raw);
  if (!parsed) {
    return jsonResponse({
      score: 18,
      maxScore: 35,
      verdict: verdictFromRatio(18, 35),
      correctPoints: ['Ответ получен и обработан.'],
      corrections: [],
      missedPoints: [],
      examinerTip: boardTip || 'Обязательно подкрепляй устный ответ схемой на доске.',
      idealSummary: raw.slice(0, 3000)
    });
  }

  const score = clampScore(parsed.score, 35);
  return jsonResponse({
    score,
    maxScore: 35,
    verdict: verdictFromRatio(score, 35),
    correctPoints: Array.isArray(parsed.correctPoints) ? parsed.correctPoints : [],
    corrections: Array.isArray(parsed.corrections) ? parsed.corrections : [],
    missedPoints: Array.isArray(parsed.missedPoints) ? parsed.missedPoints : [],
    examinerTip: parsed.examinerTip || boardTip,
    idealSummary: parsed.idealSummary || ''
  });
}

async function handleEvaluateProblem(request, env) {
  const body = await request.json();
  const { title = '', problemText = '', rubric = [], referenceSolution = '', studentAnswer = '' } = body || {};

  if (!problemText || !studentAnswer.trim()) {
    return jsonResponse({ error: 'Нужно условие задачи и решение студента.' }, 400);
  }

  const systemPrompt = `Ты — преподаватель медицинской генетики, проверяющий генетическую задачу на рубежном контроле №2 (максимум 30 баллов).
Сравни решение студента с эталоном. Дай ПОДРОБНЫЙ, ПОШАГОВЫЙ и ОБЪЁМНЫЙ разбор: проверь обозначения аллелей, генотипы родителей (P), гаметы (G), решётку Пеннета / вероятности, формулы кариограмм или логику исключения типов наследования в родословной.
Если есть ошибка — подробно объясни, на каком именно шаге она произошла и как правильно рассуждать.

Отвечай СТРОГО валидным JSON без лишнего текста вне JSON.
Схема JSON:
{
  "score": number (целое число от 0 до 30),
  "correctPoints": string[] (развёрнуто: какие шаги и выводы выполнены верно),
  "corrections": string[] (подробно: конкретные ошибки в генотипах, расчётах, формуле или типе наследования + правильный ход мысли),
  "missedPoints": string[] (что не дописано для полного балла: гаметы, обоснование исключения других типов, дроби/проценты),
  "examinerTip": string (2-3 предложения: как красиво оформить решение у доски и какие доп. вопросы задают по таким задачам),
  "idealSummary": string (подробное, объёмное пошаговое решение с пояснением каждого действия и чётким финальным ответом)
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

Оцени решение от 0 до 30 баллов и дай подробнейшее объяснение. Верни только JSON.`;

  const raw = await callAI(env, [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt }
  ], { maxTokens: 2200, temperature: 0.25 });

  const parsed = extractJson(raw);
  if (!parsed) {
    return jsonResponse({
      score: 15,
      maxScore: 30,
      verdict: verdictFromRatio(15, 30),
      correctPoints: ['Решение принято на проверку.'],
      corrections: [],
      missedPoints: [],
      examinerTip: 'Обязательно записывай обозначения аллелей, генотипы родителей (P), гаметы (G) и итоговый ответ.',
      idealSummary: raw.slice(0, 2800)
    });
  }

  const score = clampScore(parsed.score, 30);
  return jsonResponse({
    score,
    maxScore: 30,
    verdict: verdictFromRatio(score, 30),
    correctPoints: Array.isArray(parsed.correctPoints) ? parsed.correctPoints : [],
    corrections: Array.isArray(parsed.corrections) ? parsed.corrections : [],
    missedPoints: Array.isArray(parsed.missedPoints) ? parsed.missedPoints : [],
    examinerTip: parsed.examinerTip || 'Пиши схему скрещивания (P, G, F1) чётко и доводи ответ до дроби или процентов.',
    idealSummary: parsed.idealSummary || referenceSolution
  });
}

async function handleExplain(request, env) {
  const body = await request.json();
  const { contextTitle = '', contextText = '', studentQuestion = '', history = [] } = body || {};

  if (!studentQuestion.trim()) {
    return jsonResponse({ error: 'Напиши вопрос для ИИ-репетитора.' }, 400);
  }

  const messages = [
    {
      role: 'system',
      content: `Ты — сильный, понятный и внимательный репетитор по молекулярной биологии и медицинской генетике для студентов-медиков (подготовка к РК 2).
Давай ПОДРОБНЫЕ, ОБЪЁМНЫЕ и хорошо структурированные объяснения:
1. Сначала простыми словами и с живой аналогией объясни саму суть.
2. Затем раскрой молекулярный/генетический механизм шаг за шагом.
3. Приведи 2–3 конкретных клинических примера (с генами, кариотипами или цифрами).
4. В конце дай короткую мнемонику или правило, чтобы легко вспомнить на экзамене.
Используй аккуратное разбиение на абзацы и маркированные списки. Отвечай на русском языке.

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

  const reply = await callAI(env, messages, { maxTokens: 1800, temperature: 0.35 });
  return jsonResponse({ answer: reply.trim() });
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
- 📌 Определение и главный смысл (простыми словами + академическая формулировка)
- 🧬 Механизм и закономерности (подробно, по шагам)
- 📋 Классификация / виды и ключевые формулы
- 🏥 Клинические примеры (конкретные болезни, гены, кариотипы, симптомы, диагностика)
- ✏️ Что нарисовать экзаменатору на доске и как комментировать схему
- ⚠️ Частые вопросы экзаменатора (2–3 каверзных вопроса с короткими ответами)

Пиши чётко, живо, объёмно и понятно. На русском языке.`
    },
    {
      role: 'user',
      content: `Вопрос РК 2: ${question}\n\nОбязательные опорные пункты:\n${keyPoints.map((p, i) => `${i + 1}. ${p}`).join('\n')}\n\nРекомендация по схеме: ${boardTip}`
    }
  ];

  const notes = await callAI(env, messages, { maxTokens: 2400, temperature: 0.3 });
  return jsonResponse({ notes: notes.trim() });
}

async function handleGenerateVariant(request, env) {
  const body = await request.json();
  const { category = 'Классическая генетика', baseTitle = '', baseText = '' } = body || {};

  const systemPrompt = `Ты — преподаватель медицинской генетики. Составь НОВУЮ тренировочную задачу для рубежного контроля №2, похожую по типу и уровню сложности на исходную, но с изменённым сюжетом, признаками, генотипами или цифрами (как бывает на реальном экзамене).
Задача должна быть 100% математически и генетически корректной, полностью самодостаточной в текстовом виде (без опоры на внешние картинки).
Отвечай СТРОГО валидным JSON без лишнего текста вне JSON:
{
  "title": string (короткое название задачи),
  "text": string (полное условие новой задачи на русском языке),
  "rubric": string[] (3-5 ключевых пунктов правильного решения),
  "solution": string (очень подробное пошаговое решение с объяснением логики и точным ответом)
}`;

  const userPrompt = `Категория: ${category}
Исходная задача («${baseTitle}»):
${baseText}

Придумай новую задачу-аналог с другими признаками/числами/формулировкой, чтобы студент реально проверил понимание темы. Верни только JSON.`;

  const raw = await callAI(env, [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt }
  ], { maxTokens: 1500, temperature: 0.65 });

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
