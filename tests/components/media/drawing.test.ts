import { describe, expect, it } from 'vitest';
import {
    formatDrawingTagsLabel,
    getDrawingMedium,
    isClipStudioDrawing,
    mediumChoiceFromTags,
    parseDrawingTags,
    renderDrawingTagBadgesHtml,
    tagsForMediumChoice,
} from '../../../src/media/drawing';

describe('drawing media helpers', () => {
    it('auto-tags Clip Studio logs as digital + clip-studio when raw tags are empty', () => {
        expect(parseDrawingTags('', '2 sessions · 14m session span', 'かっこいい勇者')).toEqual([
            'digital',
            'clip-studio',
        ]);
        expect(getDrawingMedium('', '1 session · 20m session span', '認める絵文字')).toBe('digital');
        expect(isClipStudioDrawing('', '1 session · 20m session span', '認める絵文字')).toBe(true);
        expect(formatDrawingTagsLabel('', '1 session · 20m session span', '認める絵文字')).toBe(
            'Digital · Clip Studio',
        );
    });

    it('defaults manual/other drawing logs to analog', () => {
        expect(parseDrawingTags('', 'pencil on paper', 'Sketchbook study')).toEqual(['analog']);
        expect(getDrawingMedium('', '', 'Gesture drawing')).toBe('analog');
        expect(isClipStudioDrawing('', '', 'Gesture drawing')).toBe(false);
        expect(formatDrawingTagsLabel('', '', 'Gesture drawing')).toBe('Analog');
    });

    it('respects explicit tags and renders badges', () => {
        expect(tagsForMediumChoice('analog')).toBe('analog');
        expect(tagsForMediumChoice('digital-clip-studio')).toBe('digital,clip-studio');
        expect(tagsForMediumChoice('digital')).toBe('digital');
        expect(tagsForMediumChoice('analog', 'digital,clip-studio,ink,portrait')).toBe('analog,ink,portrait');
        expect(tagsForMediumChoice('digital-clip-studio', 'analog,watercolor')).toBe('digital,clip-studio,watercolor');

        expect(mediumChoiceFromTags('digital,clip-studio')).toBe('digital-clip-studio');
        expect(mediumChoiceFromTags('digital')).toBe('digital');
        expect(mediumChoiceFromTags('analog')).toBe('analog');

        const digitalHtml = renderDrawingTagBadgesHtml('digital,clip-studio');
        expect(digitalHtml).toContain('Digital');
        expect(digitalHtml).toContain('Clip Studio');
        expect(digitalHtml).toContain('is-digital');
        expect(digitalHtml).toContain('is-clip-studio');

        const analogHtml = renderDrawingTagBadgesHtml('analog');
        expect(analogHtml).toContain('Analog');
        expect(analogHtml).toContain('is-analog');
    });
});
