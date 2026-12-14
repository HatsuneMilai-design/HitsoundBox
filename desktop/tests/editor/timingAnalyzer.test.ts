import { expect, it, vi } from 'vitest';
import * as dsp from '@/editor/timing/timingAnalyzer';
import { TimingAnalyzerClient } from '@/editor/timing/timingAnalyzerClient';
import { timingAnalyzerCases } from '../../../tests/editor/timingAnalyzerCases';

timingAnalyzerCases({ expect, it, vi }, dsp, TimingAnalyzerClient,
  () => import('@/editor/timing/timingAnalyzer.worker'));
