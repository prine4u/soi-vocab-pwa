import { useState, useEffect, useMemo, useRef, type FormEvent } from 'react';
import {
    Layers,
    CheckCircle2,
    Puzzle,
    Trophy,
    Sparkles,
    Volume2,
    Check,
    X,
    RotateCcw,
    Star,
    Flame,
    Loader2,
    ChevronRight,
    FolderOpen,
    Headphones,
    Award,
    ArrowLeft,
    BookOpenCheck,
    Download,
    Eye,
} from 'lucide-react';
import type {
    VocabItem,
    QuizPreset,
    QuizQuestion,
    QuizAnswerRecord,
    QuizHistoryEntry,
    StudyMode,
} from '../types';
import { normalizeCategory, expandMeaningAbbreviations, formatDateTime } from '../utils/storage';
import {
    generateLocalQuiz,
    enhanceQuizWithGemini,
    getQuizQuestionTypeLabel,
    checkQuizInputAnswer,
    loadQuizHistory,
    saveQuizHistoryEntry,
    getUnitFoldersFromItems,
} from '../utils/quizGenerator';
import {
    TEXTBOOK_QUIZ_PACKS,
    TEXTBOOK_UNIT_VOCABS,
    type TextbookQuizPack,
    type TextbookQuizQuestion,
    type TextbookVocabSeed,
} from '../data/textbookQuizzes';

interface QuizLabViewProps {
    items: VocabItem[];
    allCategories: string[];
    defaultCategory: string;
    speechRate: number;
    geminiApiKey: string;
    speakWord: (text: string, rate?: number) => void;
    onLaunchUnitCards: (folderPath: string, mode: StudyMode, asCram: boolean) => void;
    onRecordQuizResults: (records: QuizAnswerRecord[]) => void;
    onToggleStarItem: (itemId: string) => void;
    onStarMultipleItems: (itemIds: string[]) => void;
    onImportTextbookVocabs: (seeds: TextbookVocabSeed[]) => void;
    showToast: (msg: string) => void;
}

interface ActiveQuestionItem {
    id: string;
    itemId: string;
    sectionBadge: string;
    numberLabel?: string;
    kind: 'choice' | 'input' | 'translate' | 'listening';
    prompt: string;
    subPrompt?: string;
    options?: string[];
    correctAnswer: string;
    acceptedAnswers?: string[];
    explanation?: string;
    ttsText?: string;
    word: string;
    phonetic?: string;
    meaning: string;
    tag?: string;
    aiGenerated?: boolean;
    rawQuizQuestion?: QuizQuestion;
}

interface ActiveAnswerRecord {
    question: ActiveQuestionItem;
    userAnswer: string;
    isCorrect: boolean;
}

const PRESET_CARDS: Array<{
    id: QuizPreset;
    title: string;
    badge: string;
    desc: string;
}> = [
    {
        id: 'unit-cards',
        title: '유닛별 단어 문제 카드',
        badge: 'STEP 1 · 암기',
        desc: '선택한 유닛의 단어를 플래시카드·예문 빈칸·스펠링으로 집중 암기해요',
    },
    {
        id: 'checkup',
        title: '체크업 문제 (Check-up)',
        badge: 'STEP 2 · 빠른 확인',
        desc: '방금 외운 유닛 단어를 영→한 / 한→영 4지선다로 빠르게 점검해요',
    },
    {
        id: 'practice',
        title: 'Practice 문제',
        badge: 'STEP 3 · 심화 응용',
        desc: '예문 문맥 빈칸(객관식·주관식)과 원어민 발음 듣기로 실력을 다져요',
    },
    {
        id: 'chapter-review',
        title: '챕터 리뷰 테스트',
        badge: 'STEP 4 · 종합 시험',
        desc: '여러 유닛(예: Unit 1~4)을 묶어 실전 시험 + 채점표 + 오답 복습까지!',
    },
];

export function QuizLabView({
    items,
    allCategories,
    defaultCategory,
    speechRate,
    geminiApiKey,
    speakWord,
    onLaunchUnitCards,
    onRecordQuizResults,
    onToggleStarItem,
    onStarMultipleItems,
    onImportTextbookVocabs,
    showToast,
}: QuizLabViewProps) {
    const unitFolders = useMemo(
        () => getUnitFoldersFromItems(items, allCategories),
        [items, allCategories]
    );

    const groupedByBook = useMemo(() => {
        const map = new Map<string, typeof unitFolders>();
        unitFolders.forEach((u) => {
            const existing = map.get(u.book) || [];
            existing.push(u);
            map.set(u.book, existing);
        });
        return Array.from(map.entries());
    }, [unitFolders]);

    const itemByWordLower = useMemo(() => {
        const map = new Map<string, VocabItem>();
        items.forEach((it) => {
            map.set(it.word.trim().toLowerCase(), it);
        });
        return map;
    }, [items]);

    // 최상단 모드 탭: 'textbook' (PDF 수록 실전 문제) vs 'auto' (단어장 자동 출제)
    const [labSource, setLabSource] = useState<'textbook' | 'auto'>('textbook');
    const [textbookUnitFilter, setTextbookUnitFilter] = useState<string>('ALL');

    const [selectedPreset, setSelectedPreset] = useState<QuizPreset>('checkup');
    const [selectedSingleUnit, setSelectedSingleUnit] = useState<string>(() => {
        if (defaultCategory && defaultCategory !== 'ALL') return defaultCategory;
        return unitFolders[0]?.path || 'ALL';
    });
    const [selectedChapterUnits, setSelectedChapterUnits] = useState<string[]>(() => {
        if (unitFolders.length === 0) return [];
        const firstBook = unitFolders[0].book;
        return unitFolders
            .filter((u) => u.book === firstBook)
            .slice(0, 4)
            .map((u) => u.path);
    });

    const [questionCount, setQuestionCount] = useState<number>(15);
    const [useAiEnhance, setUseAiEnhance] = useState<boolean>(false);
    const [isGenerating, setIsGenerating] = useState<boolean>(false);

    // 진행 중인 시험 상태
    const [stage, setStage] = useState<'setup' | 'running' | 'result'>('setup');
    const [activeQuestions, setActiveQuestions] = useState<ActiveQuestionItem[]>([]);
    const [activePresetLabel, setActivePresetLabel] = useState<string>('');
    const [activePresetType, setActivePresetType] = useState<QuizPreset>('checkup');
    const [activeScopeLabel, setActiveScopeLabel] = useState<string>('');
    const [activeAiEnhanced, setActiveAiEnhanced] = useState<boolean>(false);
    const [currentIdx, setCurrentIdx] = useState<number>(0);
    const [records, setRecords] = useState<ActiveAnswerRecord[]>([]);
    const [selectedChoice, setSelectedChoice] = useState<string | null>(null);
    const [inputAnswer, setInputAnswer] = useState<string>('');
    const [showTranslateAnswer, setShowTranslateAnswer] = useState<boolean>(false);
    const [isAnswered, setIsAnswered] = useState<boolean>(false);
    const [isCurrentCorrect, setIsCurrentCorrect] = useState<boolean>(false);

    const [history, setHistory] = useState<QuizHistoryEntry[]>(() => loadQuizHistory());
    const inputRef = useRef<HTMLInputElement | null>(null);

    const targetPoolItems = useMemo(() => {
        if (selectedPreset === 'chapter-review') {
            if (selectedChapterUnits.length === 0) return [];
            const set = new Set(selectedChapterUnits);
            return items.filter((it) => set.has(normalizeCategory(it.tag)));
        }
        if (selectedSingleUnit === 'ALL') return items;
        return items.filter((it) => {
            const norm = normalizeCategory(it.tag);
            return (
                norm === selectedSingleUnit ||
                norm.startsWith(`${selectedSingleUnit}/`)
            );
        });
    }, [items, selectedPreset, selectedSingleUnit, selectedChapterUnits]);

    const currentQuestion = activeQuestions[currentIdx] ?? null;

    // 듣기 문제 자동 발음 재생 & 주관식 입력 포커스
    useEffect(() => {
        if (stage !== 'running' || !currentQuestion || isAnswered) return;
        if (currentQuestion.kind === 'listening' && currentQuestion.ttsText) {
            speakWord(currentQuestion.ttsText, speechRate);
        }
        if (currentQuestion.kind === 'input') {
            setTimeout(() => inputRef.current?.focus(), 60);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [stage, currentIdx, currentQuestion?.id]);

    // PC 키보드 단축키 (1~5 객관식 선택, Enter 다음 문제)
    useEffect(() => {
        if (stage !== 'running' || !currentQuestion) return;

        const onKeyDown = (e: KeyboardEvent) => {
            const target = e.target as HTMLElement | null;
            const isTyping =
                target &&
                (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA');

            if (!isAnswered && !isTyping && currentQuestion.options) {
                const num = Number(e.key);
                if (num >= 1 && num <= currentQuestion.options.length) {
                    e.preventDefault();
                    handleSelectChoice(currentQuestion.options[num - 1]);
                }
            } else if (isAnswered && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                handleNextQuestion();
            }
        };

        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [stage, currentQuestion, isAnswered, currentIdx, activeQuestions.length]);

    const getScopeLabel = (): string => {
        if (selectedPreset === 'chapter-review') {
            if (selectedChapterUnits.length === 0) return '선택 없음';
            if (selectedChapterUnits.length === 1) {
                return selectedChapterUnits[0].split('/').pop() || selectedChapterUnits[0];
            }
            const first = selectedChapterUnits[0].split('/').pop();
            const last = selectedChapterUnits[selectedChapterUnits.length - 1]
                .split('/')
                .pop();
            return `${first} ~ ${last} (${selectedChapterUnits.length}유닛)`;
        }
        if (selectedSingleUnit === 'ALL') return '전체 단어장';
        return selectedSingleUnit.split('/').pop() || selectedSingleUnit;
    };

    const convertAutoQuestions = (list: QuizQuestion[]): ActiveQuestionItem[] =>
        list.map((q) => ({
            id: q.id,
            itemId: q.itemId,
            sectionBadge: getQuizQuestionTypeLabel(q.type),
            kind:
                q.type === 'listening-mc'
                    ? 'listening'
                    : q.type === 'cloze-input' || q.type === 'spelling-input'
                    ? 'input'
                    : 'choice',
            prompt: q.prompt,
            subPrompt: q.subPrompt,
            options: q.options,
            correctAnswer: q.correctAnswer,
            acceptedAnswers: q.acceptedAnswers,
            ttsText: q.word,
            word: q.word,
            phonetic: q.phonetic,
            meaning: q.meaning,
            tag: q.tag,
            aiGenerated: q.aiGenerated,
            rawQuizQuestion: q,
        }));

    const convertTextbookQuestions = (
        questions: TextbookQuizQuestion[],
        unitId: string
    ): ActiveQuestionItem[] =>
        questions.map((q) => {
            const matchedItem = q.relatedWord
                ? itemByWordLower.get(q.relatedWord.trim().toLowerCase())
                : undefined;
            return {
                id: q.id,
                itemId: matchedItem?.id || '',
                sectionBadge: q.section,
                numberLabel: q.numberLabel,
                kind: q.kind,
                prompt: q.prompt,
                subPrompt: q.subPrompt,
                options: q.options,
                correctAnswer: q.correctAnswer,
                acceptedAnswers: q.acceptedAnswers,
                explanation: q.explanation,
                ttsText: q.ttsText,
                word: q.relatedWord || q.correctAnswer,
                phonetic: matchedItem?.phonetic,
                meaning: matchedItem?.meaning || q.explanation || q.correctAnswer,
                tag: `Vocabulary Engine/${unitId}`,
            };
        });

    const beginSession = (
        questions: ActiveQuestionItem[],
        presetType: QuizPreset,
        presetLabel: string,
        scopeLabel: string,
        aiEnhanced: boolean
    ) => {
        setActiveQuestions(questions);
        setActivePresetType(presetType);
        setActivePresetLabel(presetLabel);
        setActiveScopeLabel(scopeLabel);
        setActiveAiEnhanced(aiEnhanced);
        setCurrentIdx(0);
        setRecords([]);
        setSelectedChoice(null);
        setInputAnswer('');
        setShowTranslateAnswer(false);
        setIsAnswered(false);
        setIsCurrentCorrect(false);
        setStage('running');
    };

    const startTextbookPack = (pack: TextbookQuizPack) => {
        const converted = convertTextbookQuestions(pack.questions, pack.unitId);
        beginSession(converted, pack.category, pack.badge, pack.title, false);
    };

    const startQuizWithPool = async (
        preset: Exclude<QuizPreset, 'unit-cards'>,
        pool: VocabItem[],
        scopeLabel: string,
        countOverride?: number
    ) => {
        if (pool.length === 0) {
            showToast('선택한 범위에 학습할 단어가 없습니다.');
            return;
        }

        const count = countOverride ?? questionCount;
        let generated = generateLocalQuiz(preset, pool, items, count);
        let aiUsed = false;

        if (useAiEnhance) {
            if (!geminiApiKey.trim()) {
                showToast('Gemini API 키가 없어 기본 문제로 출제합니다. (단어 추가 탭에서 키 설정 가능)');
            } else {
                setIsGenerating(true);
                try {
                    generated = await enhanceQuizWithGemini(generated, geminiApiKey);
                    aiUsed = true;
                    showToast('✨ Gemini AI가 새로운 응용 예문과 보기를 생성했습니다!');
                } catch {
                    showToast('AI 생성에 일시적 오류가 있어 기본 문제로 바로 시작합니다.');
                } finally {
                    setIsGenerating(false);
                }
            }
        }

        beginSession(
            convertAutoQuestions(generated),
            preset,
            getPresetTitle(preset),
            scopeLabel,
            aiUsed
        );
    };

    const handleStartAuto = async () => {
        if (selectedPreset === 'unit-cards') {
            onLaunchUnitCards(selectedSingleUnit, 'flashcard', true);
            return;
        }
        await startQuizWithPool(selectedPreset, targetPoolItems, getScopeLabel());
    };

    const recordAnswer = (userAns: string, correct: boolean) => {
        if (!currentQuestion) return;
        setIsAnswered(true);
        setIsCurrentCorrect(correct);
        setRecords((prev) => [
            ...prev,
            {
                question: currentQuestion,
                userAnswer: userAns,
                isCorrect: correct,
            },
        ]);
        if (currentQuestion.ttsText) {
            speakWord(currentQuestion.ttsText, speechRate);
        }
    };

    const handleSelectChoice = (option: string) => {
        if (isAnswered || !currentQuestion) return;
        setSelectedChoice(option);
        const correct =
            option.trim().toLowerCase() ===
            currentQuestion.correctAnswer.trim().toLowerCase();
        recordAnswer(option, correct);
    };

    const handleSubmitInput = (e: FormEvent) => {
        e.preventDefault();
        if (isAnswered || !currentQuestion) return;
        const accepted = currentQuestion.acceptedAnswers ?? [
            currentQuestion.correctAnswer.trim().toLowerCase(),
        ];
        const cleanInput = inputAnswer.trim().toLowerCase().replace(/\s+/g, ' ');
        const correct =
            currentQuestion.rawQuizQuestion
                ? checkQuizInputAnswer(inputAnswer, currentQuestion.rawQuizQuestion)
                : Boolean(cleanInput) &&
                  accepted.some(
                      (ans) =>
                          ans.trim().toLowerCase().replace(/\s+/g, ' ') === cleanInput
                  );
        recordAnswer(inputAnswer.trim() || '(미입력)', correct);
    };

    const handleNextQuestion = () => {
        if (currentIdx + 1 < activeQuestions.length) {
            setCurrentIdx((prev) => prev + 1);
            setSelectedChoice(null);
            setInputAnswer('');
            setShowTranslateAnswer(false);
            setIsAnswered(false);
            setIsCurrentCorrect(false);
        } else {
            // 단어장과 연결된 문제들은 학습 통계/취약단어에 자동 반영
            const linkedRecords: QuizAnswerRecord[] = records
                .filter((r) => Boolean(r.question.itemId))
                .map((r) => ({
                    question: r.question.rawQuizQuestion ?? {
                        id: r.question.id,
                        itemId: r.question.itemId,
                        word: r.question.word,
                        phonetic: r.question.phonetic,
                        meaning: r.question.meaning,
                        tag: r.question.tag,
                        type: 'en-to-ko-mc',
                        prompt: r.question.prompt,
                        correctAnswer: r.question.correctAnswer,
                    },
                    userAnswer: r.userAnswer,
                    isCorrect: r.isCorrect,
                }));

            if (linkedRecords.length > 0) {
                onRecordQuizResults(linkedRecords);
            }

            const score = records.filter((r) => r.isCorrect).length;
            const total = records.length;
            const accuracy = total > 0 ? Math.round((score / total) * 100) : 0;
            const entry: QuizHistoryEntry = {
                id: `hist-${Date.now()}`,
                preset: activePresetType,
                scopeLabel: activeScopeLabel,
                score,
                total,
                accuracy,
                aiEnhanced: activeAiEnhanced,
                createdAt: Date.now(),
            };
            setHistory(saveQuizHistoryEntry(entry));
            setStage('result');
        }
    };

    const toggleChapterUnit = (path: string) => {
        setSelectedChapterUnits((prev) =>
            prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path]
        );
    };

    const selectBookGroup = (book: string, sliceStart?: number, sliceEnd?: number) => {
        const bookUnits = unitFolders.filter((u) => u.book === book).map((u) => u.path);
        const sliced =
            sliceStart !== undefined ? bookUnits.slice(sliceStart, sliceEnd) : bookUnits;
        setSelectedChapterUnits(sliced);
    };

    const getPresetTitle = (preset: QuizPreset): string => {
        switch (preset) {
            case 'unit-cards':
                return '유닛별 단어 카드';
            case 'checkup':
                return '체크업';
            case 'practice':
                return 'Practice';
            case 'chapter-review':
                return '챕터 리뷰';
        }
    };

    const renderPresetIcon = (preset: QuizPreset) => {
        switch (preset) {
            case 'unit-cards':
                return <Layers size={18} />;
            case 'checkup':
                return <CheckCircle2 size={18} />;
            case 'practice':
                return <Puzzle size={18} />;
            case 'chapter-review':
                return <Trophy size={18} />;
        }
    };

    // PDF 수록 단어 중 아직 내 단어장에 없는 단어 수 계산
    const allTextbookSeeds = useMemo(
        () => Object.values(TEXTBOOK_UNIT_VOCABS).flat(),
        []
    );
    const missingTextbookSeeds = useMemo(
        () =>
            allTextbookSeeds.filter(
                (seed) => !itemByWordLower.has(seed.word.trim().toLowerCase())
            ),
        [allTextbookSeeds, itemByWordLower]
    );

    const filteredTextbookPacks = useMemo(() => {
        if (textbookUnitFilter === 'ALL') return TEXTBOOK_QUIZ_PACKS;
        return TEXTBOOK_QUIZ_PACKS.filter((p) => p.unitId === textbookUnitFilter);
    }, [textbookUnitFilter]);

    // ==================== 1. SETUP / HUB STAGE ====================
    if (stage === 'setup') {
        return (
            <div className="quiz-lab-container">
                <div className="quiz-hero-card">
                    <div className="quiz-hero-title">
                        <Award size={20} color="#ca8a04" />
                        <span>유닛별 문제 생성 & 교재 실전 테스트</span>
                    </div>
                    <p className="quiz-hero-desc">
                        교재 PDF(Unit 12·13·18)의 <strong>Check Up · Practice · Chapter Review</strong> 실전 문제와 단어장 자동 출제를 모두 풀 수 있어요!
                    </p>
                </div>

                {/* 상단 전환 탭: 교재 실전 문제(PDF) vs 단어장 자동 출제 */}
                <div className="quiz-source-tabs">
                    <button
                        type="button"
                        className={`quiz-source-tab ${labSource === 'textbook' ? 'active' : ''}`}
                        onClick={() => setLabSource('textbook')}
                    >
                        <BookOpenCheck size={16} />
                        <span>교재 실전 문제 (PDF 수록)</span>
                    </button>
                    <button
                        type="button"
                        className={`quiz-source-tab ${labSource === 'auto' ? 'active' : ''}`}
                        onClick={() => setLabSource('auto')}
                    >
                        <Sparkles size={16} />
                        <span>단어장 자동 출제 (전체 유닛)</span>
                    </button>
                </div>

                {labSource === 'textbook' ? (
                    <div className="textbook-pack-section">
                        {/* PDF 단어장(Unit 12, 13, 18) 1-Click 가져오기 배너 */}
                        <div className="textbook-import-banner">
                            <div className="textbook-import-info">
                                <strong>📘 Vocabulary Engine Unit 12 · 13 · 18 수록 완료</strong>
                                <span>
                                    {missingTextbookSeeds.length > 0
                                        ? `PDF에서 추출한 신규 단어 ${missingTextbookSeeds.length}개를 내 단어장에 바로 추가할 수 있어요.`
                                        : 'Unit 12, 13, 18의 모든 75단어가 이미 단어장에 등록되어 있습니다!'}
                                </span>
                            </div>
                            {missingTextbookSeeds.length > 0 && (
                                <button
                                    type="button"
                                    className="textbook-import-btn"
                                    onClick={() => onImportTextbookVocabs(missingTextbookSeeds)}
                                >
                                    <Download size={14} />
                                    {missingTextbookSeeds.length}단어 추가
                                </button>
                            )}
                        </div>

                        {/* 유닛 필터 칩 */}
                        <div className="textbook-filter-row">
                            {['ALL', 'Unit 12', 'Unit 13', 'Unit 18'].map((u) => (
                                <button
                                    key={u}
                                    type="button"
                                    className={`textbook-filter-chip ${textbookUnitFilter === u ? 'active' : ''}`}
                                    onClick={() => setTextbookUnitFilter(u)}
                                >
                                    {u === 'ALL' ? '전체 (8세트)' : u}
                                </button>
                            ))}
                        </div>

                        {/* 유닛별 단어 카드 바로가기 (Unit 12, 13, 18) */}
                        <div className="textbook-cards-strip">
                            {(['Unit 12', 'Unit 13', 'Unit 18'] as const)
                                .filter((u) => textbookUnitFilter === 'ALL' || textbookUnitFilter === u)
                                .map((u) => {
                                    const folderPath = `Vocabulary Engine/${u}`;
                                    const count = items.filter(
                                        (it) => normalizeCategory(it.tag) === folderPath
                                    ).length;
                                    return (
                                        <button
                                            key={u}
                                            type="button"
                                            className="textbook-unit-card-btn"
                                            onClick={() => {
                                                if (count === 0) {
                                                    const seeds = TEXTBOOK_UNIT_VOCABS[folderPath] || [];
                                                    onImportTextbookVocabs(seeds);
                                                }
                                                onLaunchUnitCards(folderPath, 'flashcard', true);
                                            }}
                                        >
                                            <Layers size={15} />
                                            <span>{u} 단어 카드</span>
                                            <span className="chip-count">
                                                ({count > 0 ? `${count}단어` : '자동등록+암기'})
                                            </span>
                                        </button>
                                    );
                                })}
                        </div>

                        {/* 교재 Check Up / Practice / Chapter Review 문제 팩 목록 */}
                        <div className="textbook-pack-grid">
                            {filteredTextbookPacks.map((pack) => (
                                <div key={pack.id} className={`textbook-pack-card ${pack.category}`}>
                                    <div className="textbook-pack-top">
                                        <span className={`textbook-pack-badge ${pack.category}`}>
                                            {pack.badge}
                                        </span>
                                        <span className="textbook-pack-count">
                                            총 {pack.questions.length}문항
                                        </span>
                                    </div>
                                    <div className="textbook-pack-title">{pack.title}</div>
                                    <div className="textbook-pack-sub">{pack.subtitle}</div>
                                    <button
                                        type="button"
                                        className="textbook-pack-start-btn"
                                        onClick={() => startTextbookPack(pack)}
                                    >
                                        <span>실전 문제 풀기</span>
                                        <ChevronRight size={16} />
                                    </button>
                                </div>
                            ))}
                        </div>
                    </div>
                ) : (
                    <>
                        {/* 4단계 문제 유형 선택 그리드 */}
                        <div className="quiz-preset-grid">
                            {PRESET_CARDS.map((card) => (
                                <button
                                    key={card.id}
                                    type="button"
                                    className={`quiz-preset-card ${selectedPreset === card.id ? 'active' : ''}`}
                                    onClick={() => setSelectedPreset(card.id)}
                                >
                                    <div className="quiz-preset-top">
                                        <span className={`quiz-preset-icon ${card.id}`}>
                                            {renderPresetIcon(card.id)}
                                        </span>
                                        <span className="quiz-preset-badge">{card.badge}</span>
                                    </div>
                                    <div className="quiz-preset-title">{card.title}</div>
                                    <div className="quiz-preset-desc">{card.desc}</div>
                                </button>
                            ))}
                        </div>

                        {/* 범위 및 출제 옵션 카드 */}
                        <div className="quiz-config-card">
                            <div className="quiz-config-header">
                                <FolderOpen size={16} color="#854d0e" />
                                <span>
                                    {selectedPreset === 'chapter-review'
                                        ? '시험 범위 선택 (여러 유닛 복수 선택 가능)'
                                        : '학습할 유닛(폴더) 선택'}
                                </span>
                                <span className="quiz-pool-pill">
                                    총 {targetPoolItems.length}단어
                                </span>
                            </div>

                            {selectedPreset !== 'chapter-review' ? (
                                <div className="quiz-single-unit-wrap">
                                    <select
                                        className="quiz-unit-select"
                                        value={selectedSingleUnit}
                                        onChange={(e) => setSelectedSingleUnit(e.target.value)}
                                    >
                                        <option value="ALL">전체 단어장 ({items.length}단어)</option>
                                        {groupedByBook.map(([book, units]) => (
                                            <optgroup key={book} label={book}>
                                                {units.map((u) => (
                                                    <option key={u.path} value={u.path}>
                                                        {u.label} ({u.count}단어)
                                                    </option>
                                                ))}
                                            </optgroup>
                                        ))}
                                    </select>

                                    {selectedPreset === 'unit-cards' && (
                                        <div className="unit-card-quick-modes">
                                            <button
                                                type="button"
                                                className="unit-quick-btn primary"
                                                disabled={targetPoolItems.length === 0}
                                                onClick={() =>
                                                    onLaunchUnitCards(selectedSingleUnit, 'flashcard', true)
                                                }
                                            >
                                                <Layers size={15} />
                                                플래시카드 집중 암기
                                            </button>
                                            <button
                                                type="button"
                                                className="unit-quick-btn"
                                                disabled={targetPoolItems.length === 0}
                                                onClick={() =>
                                                    onLaunchUnitCards(selectedSingleUnit, 'cloze', true)
                                                }
                                            >
                                                <Puzzle size={15} />
                                                예문 빈칸 카드
                                            </button>
                                            <button
                                                type="button"
                                                className="unit-quick-btn"
                                                disabled={targetPoolItems.length === 0}
                                                onClick={() =>
                                                    onLaunchUnitCards(selectedSingleUnit, 'spelling', true)
                                                }
                                            >
                                                스펠링 카드
                                            </button>
                                            <button
                                                type="button"
                                                className="unit-quick-btn"
                                                disabled={targetPoolItems.length === 0}
                                                onClick={() =>
                                                    onLaunchUnitCards(selectedSingleUnit, 'autoplay', false)
                                                }
                                            >
                                                ⚡ 깜빡이 연속 듣기
                                            </button>
                                        </div>
                                    )}
                                </div>
                            ) : (
                                <div className="chapter-multi-wrap">
                                    <div className="chapter-quick-bar">
                                        <button
                                            type="button"
                                            className="mini-pill-btn"
                                            onClick={() =>
                                                setSelectedChapterUnits(unitFolders.map((u) => u.path))
                                            }
                                        >
                                            전체 선택
                                        </button>
                                        <button
                                            type="button"
                                            className="mini-pill-btn"
                                            onClick={() => setSelectedChapterUnits([])}
                                        >
                                            선택 해제
                                        </button>
                                        {groupedByBook.slice(0, 2).map(([book, units]) => (
                                            <button
                                                key={book}
                                                type="button"
                                                className="mini-pill-btn yellow"
                                                onClick={() => selectBookGroup(book, 0, 4)}
                                            >
                                                {book} 1~{Math.min(4, units.length)}유닛
                                            </button>
                                        ))}
                                    </div>

                                    {groupedByBook.map(([book, units]) => (
                                        <div key={book} className="chapter-book-group">
                                            <div className="chapter-book-title">
                                                <span>📘 {book}</span>
                                                <button
                                                    type="button"
                                                    className="chapter-book-select-all"
                                                    onClick={() => selectBookGroup(book)}
                                                >
                                                    이 교재 전체 ({units.length}유닛)
                                                </button>
                                            </div>
                                            <div className="chapter-unit-chips">
                                                {units.map((u) => {
                                                    const checked = selectedChapterUnits.includes(u.path);
                                                    return (
                                                        <button
                                                            key={u.path}
                                                            type="button"
                                                            className={`chapter-unit-chip ${checked ? 'checked' : ''}`}
                                                            onClick={() => toggleChapterUnit(u.path)}
                                                        >
                                                            <span className="chip-check">
                                                                {checked ? <Check size={12} /> : null}
                                                            </span>
                                                            <span>{u.label}</span>
                                                            <span className="chip-count">({u.count})</span>
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}

                            {selectedPreset !== 'unit-cards' && (
                                <>
                                    <div className="quiz-option-row">
                                        <span className="quiz-option-label">출제 문항 수</span>
                                        <div className="quiz-count-pills">
                                            {[10, 15, 20, 30, 0].map((cnt) => (
                                                <button
                                                    key={cnt}
                                                    type="button"
                                                    className={`quiz-count-pill ${questionCount === cnt ? 'active' : ''}`}
                                                    onClick={() => setQuestionCount(cnt)}
                                                >
                                                    {cnt === 0 ? '전체' : `${cnt}문제`}
                                                </button>
                                            ))}
                                        </div>
                                    </div>

                                    <div className="quiz-ai-toggle-box">
                                        <div className="quiz-ai-toggle-info">
                                            <div className="quiz-ai-toggle-title">
                                                <Sparkles size={15} color="#ca8a04" />
                                                <span>AI(Gemini) 새 응용 예문·오답 보기 생성</span>
                                            </div>
                                            <div className="quiz-ai-toggle-sub">
                                                {geminiApiKey.trim()
                                                    ? '교재에 없는 새로운 초등 맞춤 예문과 헷갈리는 보기를 실시간 출제합니다 (최대 20문항)'
                                                    : '※ 단어 추가 탭에서 Gemini API 키를 등록하면 AI 응용 출제를 사용할 수 있어요'}
                                            </div>
                                        </div>
                                        <button
                                            type="button"
                                            className={`quiz-switch-btn ${useAiEnhance ? 'on' : ''}`}
                                            onClick={() => setUseAiEnhance((prev) => !prev)}
                                            aria-pressed={useAiEnhance}
                                        >
                                            <span className="quiz-switch-knob" />
                                        </button>
                                    </div>

                                    <button
                                        type="button"
                                        className="quiz-start-btn"
                                        disabled={targetPoolItems.length === 0 || isGenerating}
                                        onClick={handleStartAuto}
                                    >
                                        {isGenerating ? (
                                            <>
                                                <Loader2 size={18} className="spin" />
                                                AI가 응용 문제를 출제하는 중...
                                            </>
                                        ) : (
                                            <>
                                                {renderPresetIcon(selectedPreset)}
                                                <span>
                                                    {getPresetTitle(selectedPreset)} 시작하기 (
                                                    {questionCount === 0
                                                        ? targetPoolItems.length
                                                        : Math.min(questionCount, targetPoolItems.length)}
                                                    문항)
                                                </span>
                                                <ChevronRight size={18} />
                                            </>
                                        )}
                                    </button>
                                </>
                            )}
                        </div>
                    </>
                )}

                {/* 최근 시험 기록 */}
                {history.length > 0 && (
                    <div className="quiz-history-card">
                        <div className="quiz-history-title">📊 최근 테스트 기록</div>
                        <div className="quiz-history-list">
                            {history.slice(0, 5).map((h) => (
                                <div key={h.id} className="quiz-history-item">
                                    <div className="quiz-history-left">
                                        <span className={`quiz-history-tag ${h.preset}`}>
                                            {getPresetTitle(h.preset)}
                                        </span>
                                        <span className="quiz-history-scope">
                                            {h.scopeLabel}
                                            {h.aiEnhanced && ' ✨'}
                                        </span>
                                        <span className="quiz-history-date">
                                            {formatDateTime(h.createdAt)}
                                        </span>
                                    </div>
                                    <div
                                        className={`quiz-history-score ${
                                            h.accuracy >= 80 ? 'high' : h.accuracy >= 60 ? 'mid' : 'low'
                                        }`}
                                    >
                                        {h.accuracy}점 ({h.score}/{h.total})
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                )}
            </div>
        );
    }

    // ==================== 2. RUNNING QUIZ STAGE ====================
    if (stage === 'running' && currentQuestion) {
        const progressPct = Math.round(((currentIdx + 1) / activeQuestions.length) * 100);
        const correctSoFar = records.filter((r) => r.isCorrect).length;

        return (
            <div className="quiz-runner-container">
                <div className="quiz-runner-top">
                    <button
                        type="button"
                        className="quiz-back-btn"
                        onClick={() => setStage('setup')}
                    >
                        <ArrowLeft size={15} />
                        나가기
                    </button>
                    <div className="quiz-runner-meta">
                        <span className="quiz-runner-scope">
                            {activePresetLabel} · {activeScopeLabel}
                        </span>
                        <span className="quiz-runner-progress-text">
                            {currentIdx + 1} / {activeQuestions.length} (정답 {correctSoFar})
                        </span>
                    </div>
                </div>

                <div className="quiz-progress-track">
                    <div
                        className="quiz-progress-fill"
                        style={{ width: `${progressPct}%` }}
                    />
                </div>

                <div className="study-card quiz-question-card">
                    <div className="card-top-row">
                        <div className="card-badges-left">
                            {currentQuestion.numberLabel && (
                                <span
                                    className="badge-state"
                                    style={{ background: '#0f172a', color: '#ffed00', fontWeight: 800 }}
                                >
                                    Q.{currentQuestion.numberLabel}
                                </span>
                            )}
                            <span
                                className="badge-state"
                                style={{ background: '#fef08a', color: '#854d0e', fontWeight: 800 }}
                            >
                                {currentQuestion.sectionBadge}
                            </span>
                            {currentQuestion.aiGenerated && (
                                <span
                                    className="badge-state"
                                    style={{ background: '#ede9fe', color: '#6d28d9', fontWeight: 800 }}
                                >
                                    ✨ AI 응용
                                </span>
                            )}
                        </div>
                        {currentQuestion.ttsText && (
                            <button
                                type="button"
                                className="icon-circle-btn"
                                title="발음 듣기"
                                onClick={() => speakWord(currentQuestion.ttsText!, speechRate)}
                            >
                                <Volume2 size={18} />
                            </button>
                        )}
                    </div>

                    <div className="quiz-question-body">
                        {currentQuestion.kind === 'listening' ? (
                            <div className="quiz-listening-box">
                                <button
                                    type="button"
                                    className="quiz-big-listen-btn"
                                    onClick={() =>
                                        currentQuestion.ttsText &&
                                        speakWord(currentQuestion.ttsText, speechRate)
                                    }
                                >
                                    <Headphones size={26} />
                                    <span>발음 다시 듣기</span>
                                </button>
                                <div className="quiz-subprompt">{currentQuestion.prompt}</div>
                                {isAnswered && currentQuestion.subPrompt && (
                                    <div className="quiz-hint-pill">{currentQuestion.subPrompt}</div>
                                )}
                            </div>
                        ) : currentQuestion.prompt.includes('[ _____ ]') ||
                          currentQuestion.kind === 'translate' ? (
                            <div className="quiz-cloze-box">
                                <div className="quiz-cloze-sentence">
                                    {currentQuestion.prompt}
                                </div>
                                {currentQuestion.subPrompt && (
                                    <div className="quiz-cloze-ko">
                                        {currentQuestion.subPrompt}
                                    </div>
                                )}
                            </div>
                        ) : (
                            <div className="quiz-standard-prompt">
                                <div className="quiz-main-prompt">{currentQuestion.prompt}</div>
                                {currentQuestion.subPrompt && (
                                    <div className="quiz-subprompt">
                                        {currentQuestion.subPrompt}
                                    </div>
                                )}
                            </div>
                        )}

                        {/* 객관식 보기 (3~5지선다) */}
                        {currentQuestion.options && (
                            <div className="quiz-options-grid">
                                {currentQuestion.options.map((opt, idx) => {
                                    const isCorrectOpt =
                                        opt.trim().toLowerCase() ===
                                        currentQuestion.correctAnswer.trim().toLowerCase();
                                    const isChosen = selectedChoice === opt;
                                    let optClass = 'quiz-option-btn';
                                    if (isAnswered) {
                                        if (isCorrectOpt) optClass += ' correct';
                                        else if (isChosen) optClass += ' wrong';
                                        else optClass += ' dimmed';
                                    }

                                    return (
                                        <button
                                            key={`${opt}-${idx}`}
                                            type="button"
                                            className={optClass}
                                            disabled={isAnswered}
                                            onClick={() => handleSelectChoice(opt)}
                                        >
                                            <span className="quiz-option-num">{idx + 1}</span>
                                            <span className="quiz-option-text">{opt}</span>
                                            {isAnswered && isCorrectOpt && (
                                                <Check size={17} className="quiz-opt-icon" />
                                            )}
                                            {isAnswered && isChosen && !isCorrectOpt && (
                                                <X size={17} className="quiz-opt-icon" />
                                            )}
                                        </button>
                                    );
                                })}
                            </div>
                        )}

                        {/* 주관식 입력 */}
                        {currentQuestion.kind === 'input' && !isAnswered && (
                            <div className="quiz-input-section">
                                <div className="spelling-length-hint">
                                    <span className="length-badge">
                                        {currentQuestion.correctAnswer.length}글자
                                    </span>
                                    <div className="length-slots">
                                        {currentQuestion.correctAnswer.split('').map((ch, idx) => (
                                            <span
                                                key={idx}
                                                className={`slot-char ${idx < inputAnswer.length ? 'filled' : ''}`}
                                            >
                                                {ch === ' '
                                                    ? '·'
                                                    : idx < inputAnswer.length
                                                    ? inputAnswer[idx]
                                                    : '_'}
                                            </span>
                                        ))}
                                    </div>
                                </div>
                                <form className="spelling-form" onSubmit={handleSubmitInput}>
                                    <input
                                        ref={inputRef}
                                        type="text"
                                        className="spelling-input"
                                        placeholder="정답을 입력 후 엔터..."
                                        value={inputAnswer}
                                        onChange={(e) => setInputAnswer(e.target.value)}
                                        autoComplete="off"
                                        autoCorrect="off"
                                        autoCapitalize="off"
                                        spellCheck={false}
                                        enterKeyHint="done"
                                    />
                                    <button type="submit" className="submit-btn">
                                        확인
                                    </button>
                                </form>
                            </div>
                        )}

                        {/* Practice C 문장 해석 자가 채점 */}
                        {currentQuestion.kind === 'translate' && !isAnswered && (
                            <div className="quiz-translate-box">
                                {!showTranslateAnswer ? (
                                    <button
                                        type="button"
                                        className="quiz-start-btn"
                                        onClick={() => setShowTranslateAnswer(true)}
                                    >
                                        <Eye size={17} />
                                        <span>소리 내어 해석한 뒤 모범 해석 확인하기</span>
                                    </button>
                                ) : (
                                    <div className="quiz-translate-reveal">
                                        <div className="quiz-translate-model-label">모범 해석</div>
                                        <div className="quiz-translate-model-text">
                                            {currentQuestion.correctAnswer}
                                        </div>
                                        <div className="quiz-translate-self-btns">
                                            <button
                                                type="button"
                                                className="quiz-self-btn ok"
                                                onClick={() => recordAnswer('해석 성공', true)}
                                            >
                                                <Check size={16} /> 정확히 해석했어요
                                            </button>
                                            <button
                                                type="button"
                                                className="quiz-self-btn retry"
                                                onClick={() => recordAnswer('해석 다시 복습', false)}
                                            >
                                                <X size={16} /> 다시 복습할래요
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}

                        {/* 채점 피드백 & 다음 문제 버튼 */}
                        {isAnswered && (
                            <div
                                className={`quiz-feedback-bar ${isCurrentCorrect ? 'correct' : 'wrong'}`}
                            >
                                <div className="quiz-feedback-top">
                                    {isCurrentCorrect ? (
                                        <>
                                            <Check size={18} />
                                            <strong>정답입니다! 잘했어요 👏</strong>
                                        </>
                                    ) : (
                                        <>
                                            <X size={18} />
                                            <strong>
                                                아쉬워요! 정답: &ldquo;{currentQuestion.correctAnswer}&rdquo;
                                            </strong>
                                        </>
                                    )}
                                </div>
                                <div className="quiz-feedback-detail">
                                    {currentQuestion.explanation ? (
                                        <span>💡 {currentQuestion.explanation}</span>
                                    ) : (
                                        <>
                                            <strong>{currentQuestion.word}</strong>{' '}
                                            {currentQuestion.phonetic && (
                                                <span>{currentQuestion.phonetic}</span>
                                            )}{' '}
                                            ·{' '}
                                            {
                                                expandMeaningAbbreviations(
                                                    currentQuestion.meaning
                                                ).split('\n')[0]
                                            }
                                        </>
                                    )}
                                </div>
                                <button
                                    type="button"
                                    className="quiz-next-btn"
                                    onClick={handleNextQuestion}
                                >
                                    {currentIdx + 1 < activeQuestions.length
                                        ? '다음 문제 →'
                                        : '채점표 확인하기 🏆'}
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            </div>
        );
    }

    // ==================== 3. RESULT & GRADING REPORT STAGE ====================
    const correctCount = records.filter((r) => r.isCorrect).length;
    const totalCount = records.length;
    const accuracy = totalCount > 0 ? Math.round((correctCount / totalCount) * 100) : 0;
    const wrongRecords = records.filter((r) => !r.isCorrect);
    const itemById = new Map(items.map((it) => [it.id, it]));
    const wrongLinkedIds = wrongRecords
        .map((r) => r.question.itemId)
        .filter((id): id is string => Boolean(id));

    return (
        <div className="quiz-result-container">
            <div className="quiz-score-card">
                <div className="quiz-score-trophy">
                    {accuracy === 100 ? '🏆' : accuracy >= 80 ? '🌟' : accuracy >= 60 ? '👍' : '💪'}
                </div>
                <div className="quiz-score-label">
                    {activePresetLabel} · {activeScopeLabel}
                </div>
                <div className="quiz-score-big">
                    {accuracy}
                    <span>점</span>
                </div>
                <div className="quiz-score-sub">
                    총 {totalCount}문제 중 <strong>{correctCount}개 정답</strong>
                    {wrongRecords.length > 0 && ` · ${wrongRecords.length}개 오답`}
                </div>
                <div className="quiz-score-msg">
                    {accuracy === 100
                        ? '완벽해요! 소이 실력이 쑥쑥 늘고 있어요!'
                        : accuracy >= 80
                        ? '아주 잘했어요! 틀린 문제만 한 번 더 체크해 볼까요?'
                        : '괜찮아요! 오답노트로 틀린 문제만 다시 풀어보면 금방 외워져요.'}
                </div>

                {wrongLinkedIds.length > 0 && (
                    <div className="quiz-weak-sync-notice">
                        <Flame size={14} />
                        <span>
                            단어장과 연결된 오답 {wrongLinkedIds.length}개가 취약 단어(🔥)에 자동 반영되었습니다.
                        </span>
                    </div>
                )}

                <div className="quiz-result-actions">
                    {wrongRecords.length > 0 && (
                        <button
                            type="button"
                            className="quiz-result-btn primary"
                            onClick={() => {
                                const retryQs = wrongRecords.map((r) => r.question);
                                beginSession(
                                    retryQs,
                                    activePresetType,
                                    `${activePresetLabel} 오답 복습`,
                                    activeScopeLabel,
                                    activeAiEnhanced
                                );
                            }}
                        >
                            <RotateCcw size={15} />
                            틀린 {wrongRecords.length}문제만 다시 풀기
                        </button>
                    )}
                    {wrongLinkedIds.length > 0 && (
                        <button
                            type="button"
                            className="quiz-result-btn star"
                            onClick={() => onStarMultipleItems(wrongLinkedIds)}
                        >
                            <Star size={15} />
                            틀린 단어 모두 별표(⭐) 추가
                        </button>
                    )}
                    <button
                        type="button"
                        className="quiz-result-btn"
                        onClick={() =>
                            beginSession(
                                activeQuestions,
                                activePresetType,
                                activePresetLabel,
                                activeScopeLabel,
                                activeAiEnhanced
                            )
                        }
                    >
                        처음부터 다시 풀기
                    </button>
                    <button
                        type="button"
                        className="quiz-result-btn"
                        onClick={() => setStage('setup')}
                    >
                        테스트 메뉴로
                    </button>
                </div>
            </div>

            {wrongRecords.length > 0 && (
                <div className="quiz-wrong-list-card">
                    <div className="quiz-wrong-list-title">
                        📝 틀린 문제 오답노트 ({wrongRecords.length})
                    </div>
                    <div className="quiz-wrong-list">
                        {wrongRecords.map((rec, idx) => {
                            const liveItem = rec.question.itemId
                                ? itemById.get(rec.question.itemId)
                                : undefined;
                            const isStarred = Boolean(liveItem?.starred);
                            return (
                                <div key={`${rec.question.id}-${idx}`} className="quiz-wrong-row">
                                    <div className="quiz-wrong-main">
                                        <div className="quiz-wrong-word-line">
                                            <strong>
                                                {rec.question.numberLabel
                                                    ? `Q.${rec.question.numberLabel} `
                                                    : ''}
                                                {rec.question.prompt}
                                            </strong>
                                            <span className="quiz-wrong-type-chip">
                                                {rec.question.sectionBadge}
                                            </span>
                                        </div>
                                        {rec.question.explanation && (
                                            <div className="quiz-wrong-meaning">
                                                💡 {rec.question.explanation}
                                            </div>
                                        )}
                                        <div className="quiz-wrong-compare">
                                            <span className="wrong-ans">내 답: {rec.userAnswer}</span>
                                            <span className="right-ans">
                                                정답: {rec.question.correctAnswer}
                                            </span>
                                        </div>
                                    </div>
                                    <div className="quiz-wrong-btns">
                                        {rec.question.itemId && (
                                            <button
                                                type="button"
                                                className={`star-circle-btn ${isStarred ? 'active' : ''}`}
                                                style={{ width: 34, height: 34 }}
                                                title="별표 토글"
                                                onClick={() =>
                                                    onToggleStarItem(rec.question.itemId)
                                                }
                                            >
                                                <Star
                                                    size={16}
                                                    fill={isStarred ? 'currentColor' : 'none'}
                                                />
                                            </button>
                                        )}
                                        {rec.question.ttsText && (
                                            <button
                                                type="button"
                                                className="icon-circle-btn"
                                                style={{ width: 34, height: 34 }}
                                                title="발음 듣기"
                                                onClick={() =>
                                                    speakWord(rec.question.ttsText!, speechRate)
                                                }
                                            >
                                                <Volume2 size={16} />
                                            </button>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}
        </div>
    );
}
