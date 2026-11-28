import type { Card } from 'ts-fsrs';

export interface VocabItemStats {
    wins: number;
    losses: number;
    recentHistory: Array<'O' | 'X'>;
    totalTimeMs: number;
    lastSolvedAt?: number;
}

export interface VocabItem {
    id: string;
    word: string;
    phonetic?: string;
    meaning: string;
    example?: string;
    tag?: string;
    starred?: boolean;
    itemStats?: VocabItemStats;
    card: Card;
    createdAt: number;
}

export interface ExtractedVocabDraft {
    id: string;
    unit?: string;
    word: string;
    phonetic: string;
    meaning: string;
    example: string;
    selected: boolean;
}

export interface StudyStats {
    streak: number;
    lastStudyDate: string | null;
    todayDate: string;
    todayReviewed: number;
    todayCorrect: number;
    todayWrong: number;
}

export interface CloudSyncState {
    updatedAt: number;
    items: VocabItem[];
    categories: string[];
    stats: StudyStats | null;
}

export type StudyMode = 'flashcard' | 'cloze' | 'spelling' | 'autoplay';
export type StudyFilter = 'all' | 'starred' | 'weak';
export type AppTab = 'study' | 'add' | 'list';

export type QuizPreset = 'unit-cards' | 'checkup' | 'practice' | 'chapter-review';

export type QuizQuestionType =
    | 'en-to-ko-mc'
    | 'ko-to-en-mc'
    | 'cloze-mc'
    | 'cloze-input'
    | 'listening-mc'
    | 'spelling-input';

export interface QuizQuestion {
    id: string;
    itemId: string;
    word: string;
    phonetic?: string;
    meaning: string;
    example?: string;
    tag?: string;
    type: QuizQuestionType;
    prompt: string;
    subPrompt?: string;
    options?: string[];
    correctAnswer: string;
    acceptedAnswers?: string[];
    aiGenerated?: boolean;
}

export interface QuizAnswerRecord {
    question: QuizQuestion;
    userAnswer: string;
    isCorrect: boolean;
}

export interface QuizHistoryEntry {
    id: string;
    preset: QuizPreset;
    scopeLabel: string;
    score: number;
    total: number;
    accuracy: number;
    aiEnhanced: boolean;
    createdAt: number;
}