import type {
    VocabItem,
    QuizPreset,
    QuizQuestion,
    QuizQuestionType,
    QuizHistoryEntry,
} from '../types';
import {
    expandMeaningAbbreviations,
    getSpellingPromptMeaning,
    generateClozeData,
    normalizeCategory,
} from './storage';

const QUIZ_HISTORY_STORAGE_KEY = 'soi_vocab_quiz_history_v1';
const PRIMARY_AI_MODEL = 'gemini-4-hydrogen';
const FALLBACK_AI_MODEL = 'gemini-3.8-flash';

function shuffleArray<T>(arr: T[]): T[] {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
}

function getShortMeaning(item: VocabItem): string {
    const promptSafe = getSpellingPromptMeaning(item.meaning, item.word);
    const expanded = expandMeaningAbbreviations(promptSafe);
    const firstLine = expanded
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)[0];
    return firstLine || expanded.trim() || item.meaning.trim();
}

function pickDistractors(
    target: VocabItem,
    pool: VocabItem[],
    allItems: VocabItem[],
    mode: 'word' | 'meaning',
    count: number = 3
): string[] {
    const targetVal =
        mode === 'word'
            ? target.word.trim().toLowerCase()
            : getShortMeaning(target).toLowerCase();

    const seen = new Set<string>([targetVal]);
    const picked: string[] = [];

    const collectFrom = (source: VocabItem[]) => {
        for (const candidate of shuffleArray(source)) {
            if (picked.length >= count) break;
            if (candidate.id === target.id) continue;
            const rawVal =
                mode === 'word' ? candidate.word.trim() : getShortMeaning(candidate);
            const normVal = rawVal.toLowerCase();
            if (!rawVal || seen.has(normVal)) continue;
            seen.add(normVal);
            picked.push(rawVal);
        }
    };

    // 1순위: 같은 범위(유닛/챕터) 내 단어에서 오답 보기 추출 (학습 효과 극대화)
    collectFrom(pool);
    // 2순위: 부족하면 전체 단어장에서 보충
    if (picked.length < count) {
        collectFrom(allItems);
    }

    return picked;
}

function buildQuestion(
    item: VocabItem,
    type: QuizQuestionType,
    pool: VocabItem[],
    allItems: VocabItem[],
    index: number
): QuizQuestion {
    const shortMeaning = getShortMeaning(item);
    const baseWord = item.word.trim();

    if (type === 'en-to-ko-mc') {
        const distractors = pickDistractors(item, pool, allItems, 'meaning', 3);
        const options = shuffleArray([shortMeaning, ...distractors]);
        return {
            id: `q-${item.id}-${index}-${Date.now()}`,
            itemId: item.id,
            word: baseWord,
            phonetic: item.phonetic,
            meaning: item.meaning,
            example: item.example,
            tag: item.tag,
            type,
            prompt: baseWord,
            subPrompt: item.phonetic || undefined,
            options,
            correctAnswer: shortMeaning,
        };
    }

    if (type === 'ko-to-en-mc') {
        const distractors = pickDistractors(item, pool, allItems, 'word', 3);
        const options = shuffleArray([baseWord, ...distractors]);
        return {
            id: `q-${item.id}-${index}-${Date.now()}`,
            itemId: item.id,
            word: baseWord,
            phonetic: item.phonetic,
            meaning: item.meaning,
            example: item.example,
            tag: item.tag,
            type,
            prompt: shortMeaning,
            subPrompt: '뜻에 알맞은 영어 단어를 고르세요',
            options,
            correctAnswer: baseWord,
        };
    }

    if (type === 'listening-mc') {
        const distractors = pickDistractors(item, pool, allItems, 'word', 3);
        const options = shuffleArray([baseWord, ...distractors]);
        return {
            id: `q-${item.id}-${index}-${Date.now()}`,
            itemId: item.id,
            word: baseWord,
            phonetic: item.phonetic,
            meaning: item.meaning,
            example: item.example,
            tag: item.tag,
            type,
            prompt: '발음을 잘 듣고 알맞은 영어 단어를 고르세요',
            subPrompt: `힌트 뜻: ${shortMeaning}`,
            options,
            correctAnswer: baseWord,
        };
    }

    if (type === 'cloze-mc' || type === 'cloze-input') {
        const cloze = generateClozeData(item.word, item.meaning, item.example);
        if (cloze.hasExample) {
            const answerWord = cloze.matchedWord || baseWord;
            const accepted = Array.from(
                new Set([
                    answerWord.trim().toLowerCase(),
                    baseWord.toLowerCase(),
                    cloze.targetWord.trim().toLowerCase(),
                ])
            );

            if (type === 'cloze-mc') {
                const distractors = pickDistractors(item, pool, allItems, 'word', 3);
                const options = shuffleArray([answerWord, ...distractors]);
                return {
                    id: `q-${item.id}-${index}-${Date.now()}`,
                    itemId: item.id,
                    word: baseWord,
                    phonetic: item.phonetic,
                    meaning: item.meaning,
                    example: item.example,
                    tag: item.tag,
                    type: 'cloze-mc',
                    prompt: `${cloze.prefix}[ _____ ]${cloze.suffix}`,
                    subPrompt: cloze.koreanTranslation || shortMeaning,
                    options,
                    correctAnswer: answerWord,
                    acceptedAnswers: accepted,
                };
            }

            return {
                id: `q-${item.id}-${index}-${Date.now()}`,
                itemId: item.id,
                word: baseWord,
                phonetic: item.phonetic,
                meaning: item.meaning,
                example: item.example,
                tag: item.tag,
                type: 'cloze-input',
                prompt: `${cloze.prefix}[ _____ ]${cloze.suffix}`,
                subPrompt: cloze.koreanTranslation || shortMeaning,
                correctAnswer: answerWord,
                acceptedAnswers: accepted,
            };
        }

        // 예문이 없는 단어는 자연스럽게 스펠링/영단어 고르기로 대체
        return buildQuestion(
            item,
            type === 'cloze-input' ? 'spelling-input' : 'ko-to-en-mc',
            pool,
            allItems,
            index
        );
    }

    // spelling-input
    return {
        id: `q-${item.id}-${index}-${Date.now()}`,
        itemId: item.id,
        word: baseWord,
        phonetic: item.phonetic,
        meaning: item.meaning,
        example: item.example,
        tag: item.tag,
        type: 'spelling-input',
        prompt: shortMeaning,
        subPrompt: '뜻에 맞는 영어 스펠링을 직접 입력하세요',
        correctAnswer: baseWord,
        acceptedAnswers: [
            baseWord.toLowerCase(),
            baseWord.replace(/\s*\([^)]*\)/g, '').trim().toLowerCase(),
        ],
    };
}

export function generateLocalQuiz(
    preset: Exclude<QuizPreset, 'unit-cards'>,
    poolItems: VocabItem[],
    allItems: VocabItem[],
    questionCount: number
): QuizQuestion[] {
    if (poolItems.length === 0) return [];

    const shuffled = shuffleArray(poolItems);
    const targetCount =
        questionCount <= 0
            ? shuffled.length
            : Math.min(questionCount, shuffled.length);
    const selected = shuffled.slice(0, targetCount);

    return selected.map((item, idx) => {
        let qType: QuizQuestionType;

        if (preset === 'checkup') {
            // 체크업: 빠른 4지선다 (영→한 50%, 한→영 50%)
            qType = idx % 2 === 0 ? 'en-to-ko-mc' : 'ko-to-en-mc';
        } else if (preset === 'practice') {
            // Practice: 예문 빈칸(객관식) → 발음 듣고 맞추기 → 예문 빈칸(주관식) 순환
            const pattern: QuizQuestionType[] = [
                'cloze-mc',
                'listening-mc',
                'cloze-input',
                'cloze-mc',
            ];
            qType = pattern[idx % pattern.length];
        } else {
            // 챕터 리뷰 테스트: 4가지 시험 유형 골고루 출제
            const examPattern: QuizQuestionType[] = [
                'en-to-ko-mc',
                'ko-to-en-mc',
                'cloze-mc',
                'listening-mc',
                'spelling-input',
            ];
            qType = examPattern[idx % examPattern.length];
        }

        return buildQuestion(item, qType, poolItems, allItems, idx);
    });
}

export function getQuizQuestionTypeLabel(type: QuizQuestionType): string {
    switch (type) {
        case 'en-to-ko-mc':
            return '영 → 한 4지선다';
        case 'ko-to-en-mc':
            return '한 → 영 4지선다';
        case 'cloze-mc':
            return '예문 빈칸 객관식';
        case 'cloze-input':
            return '예문 빈칸 쓰기';
        case 'listening-mc':
            return '발음 듣기 평가';
        case 'spelling-input':
            return '스펠링 받아쓰기';
        default:
            return '문제';
    }
}

export function checkQuizInputAnswer(
    userInput: string,
    question: QuizQuestion
): boolean {
    const cleanInput = userInput.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!cleanInput) return false;
    const accepted = question.acceptedAnswers ?? [
        question.correctAnswer.trim().toLowerCase(),
    ];
    return accepted.some(
        (ans) => ans.trim().toLowerCase().replace(/\s+/g, ' ') === cleanInput
    );
}

/**
 * Gemini AI를 활용해 교재에 없는 새로운 응용 예문(빈칸)과
 * 교육적인 헷갈리는 오답 보기(distractors)를 생성하여 문제를 업그레이드합니다.
 */
export async function enhanceQuizWithGemini(
    questions: QuizQuestion[],
    apiKey: string
): Promise<QuizQuestion[]> {
    const cleanKey = apiKey.trim();
    if (!cleanKey || questions.length === 0) return questions;

    // 너무 긴 프롬프트 방지 (최대 20문항까지 AI 응용)
    const targetSlice = questions.slice(0, 20);
    const wordPayload = targetSlice.map((q, idx) => ({
        idx,
        word: q.word,
        meaning: q.meaning.split('\n')[0],
        type: q.type,
    }));

    const promptText = `당신은 초등학생(초4~초6) 영어 단어 시험 출제 선생님입니다.
아래 영어 단어 목록을 보고, 각 문항(idx)에 대해 교재에 없는 **새로운 쉬운 일상 예문**과 **헷갈리기 좋은 오답 보기 3개**를 만들어 JSON으로 반환하세요.

[규칙]
1. clozeSentence: 초등학생이 이해하기 쉬운 자연스러운 영어 문장을 만들고, 정답 단어가 들어갈 자리는 반드시 "[ _____ ]"로 비워두세요.
2. koreanTranslation: clozeSentence의 자연스러운 한글 해석을 적으세요.
3. wordDistractors: 정답 영어 단어(word)와 품사나 철자가 비슷해서 헷갈릴 만한 다른 초등/중등 영단어 3개 (정답과 중복 금지).
4. meaningDistractors: 정답 한국어 뜻과 헷갈릴 만한 그럴듯한 한국어 뜻 3개 (정답과 중복 금지).

[단어 목록]
${JSON.stringify(wordPayload)}`;

    const body = {
        contents: [{ role: 'user', parts: [{ text: promptText }] }],
        generationConfig: {
            temperature: 0.4,
            maxOutputTokens: 8192,
            responseMimeType: 'application/json',
            responseSchema: {
                type: 'OBJECT',
                properties: {
                    items: {
                        type: 'ARRAY',
                        items: {
                            type: 'OBJECT',
                            properties: {
                                idx: { type: 'INTEGER' },
                                clozeSentence: { type: 'STRING' },
                                koreanTranslation: { type: 'STRING' },
                                wordDistractors: {
                                    type: 'ARRAY',
                                    items: { type: 'STRING' },
                                },
                                meaningDistractors: {
                                    type: 'ARRAY',
                                    items: { type: 'STRING' },
                                },
                            },
                            required: [
                                'idx',
                                'clozeSentence',
                                'koreanTranslation',
                                'wordDistractors',
                                'meaningDistractors',
                            ],
                        },
                    },
                },
                required: ['items'],
            },
        },
    };

    const callModel = (model: string) =>
        fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-goog-api-key': cleanKey,
                },
                body: JSON.stringify(body),
            }
        );

    let response = await callModel(PRIMARY_AI_MODEL);
    if (
        !response.ok &&
        (response.status === 400 || response.status === 404 || response.status === 429)
    ) {
        response = await callModel(FALLBACK_AI_MODEL);
    }

    if (!response.ok) {
        throw new Error(`Gemini AI 응답 오류 (${response.status})`);
    }

    const data = (await response.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    const cleaned = rawText
        .replace(/^```json\s*/i, '')
        .replace(/```\s*$/i, '')
        .trim();

    const parsed = JSON.parse(cleaned) as {
        items?: Array<{
            idx: number;
            clozeSentence?: string;
            koreanTranslation?: string;
            wordDistractors?: string[];
            meaningDistractors?: string[];
        }>;
    };

    const byIdx = new Map<
        number,
        {
            clozeSentence?: string;
            koreanTranslation?: string;
            wordDistractors?: string[];
            meaningDistractors?: string[];
        }
    >();
    (parsed.items || []).forEach((it) => {
        if (typeof it.idx === 'number') byIdx.set(it.idx, it);
    });

    return questions.map((q, idx) => {
        const ai = byIdx.get(idx);
        if (!ai) return q;

        const next: QuizQuestion = { ...q, aiGenerated: true };

        if (q.type === 'en-to-ko-mc' && Array.isArray(ai.meaningDistractors)) {
            const validDists = ai.meaningDistractors
                .map((d) => d.trim())
                .filter(
                    (d) =>
                        d.length > 0 &&
                        d.toLowerCase() !== q.correctAnswer.trim().toLowerCase()
                )
                .slice(0, 3);
            if (validDists.length === 3) {
                next.options = shuffleArray([q.correctAnswer, ...validDists]);
            }
        } else if (
            (q.type === 'ko-to-en-mc' || q.type === 'listening-mc') &&
            Array.isArray(ai.wordDistractors)
        ) {
            const validDists = ai.wordDistractors
                .map((d) => d.trim())
                .filter(
                    (d) =>
                        d.length > 0 &&
                        d.toLowerCase() !== q.correctAnswer.trim().toLowerCase()
                )
                .slice(0, 3);
            if (validDists.length === 3) {
                next.options = shuffleArray([q.correctAnswer, ...validDists]);
            }
        } else if (q.type === 'cloze-mc' || q.type === 'cloze-input') {
            if (
                ai.clozeSentence &&
                ai.clozeSentence.includes('_____') &&
                ai.koreanTranslation
            ) {
                next.prompt = ai.clozeSentence.trim();
                next.subPrompt = ai.koreanTranslation.trim();
                next.correctAnswer = q.word;
                next.acceptedAnswers = [q.word.trim().toLowerCase()];
            }
            if (q.type === 'cloze-mc' && Array.isArray(ai.wordDistractors)) {
                const validDists = ai.wordDistractors
                    .map((d) => d.trim())
                    .filter(
                        (d) =>
                            d.length > 0 &&
                            d.toLowerCase() !== next.correctAnswer.trim().toLowerCase()
                    )
                    .slice(0, 3);
                if (validDists.length === 3) {
                    next.options = shuffleArray([next.correctAnswer, ...validDists]);
                }
            }
        }

        return next;
    });
}

export function loadQuizHistory(): QuizHistoryEntry[] {
    try {
        const raw = localStorage.getItem(QUIZ_HISTORY_STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw) as unknown;
        return Array.isArray(parsed) ? (parsed as QuizHistoryEntry[]) : [];
    } catch {
        return [];
    }
}

export function saveQuizHistoryEntry(entry: QuizHistoryEntry): QuizHistoryEntry[] {
    const existing = loadQuizHistory();
    const next = [entry, ...existing].slice(0, 20);
    localStorage.setItem(QUIZ_HISTORY_STORAGE_KEY, JSON.stringify(next));
    return next;
}

export function getUnitFoldersFromItems(
    items: VocabItem[],
    allCategories: string[]
): Array<{ path: string; label: string; book: string; count: number }> {
    const countMap = new Map<string, number>();
    items.forEach((it) => {
        const norm = normalizeCategory(it.tag);
        countMap.set(norm, (countMap.get(norm) || 0) + 1);
    });

    const paths = new Set<string>([...allCategories, ...countMap.keys()]);
    const list: Array<{ path: string; label: string; book: string; count: number }> = [];

    paths.forEach((path) => {
        const count = countMap.get(path) || 0;
        if (count === 0) return;
        const segments = path.split('/').filter(Boolean);
        const book = segments.length > 1 ? segments[0] : '기타 단어장';
        const label = segments.length > 1 ? segments.slice(1).join(' / ') : path;
        list.push({ path, label, book, count });
    });

    return list.sort((a, b) => a.path.localeCompare(b.path, 'ko', { numeric: true }));
}
