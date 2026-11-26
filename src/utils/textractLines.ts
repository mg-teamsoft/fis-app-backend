import type { Block } from '@aws-sdk/client-textract';

/** Reunite table columns returned as separate LINE blocks without losing page boundaries. */
export function reconstructTextractLines(blocks: Block[]): string[] {
  const lines = blocks.filter(block => block.BlockType === 'LINE' && block.Text);
  // Keep provider order if positions are incomplete rather than guessing alignment.
  if (lines.some(line => !line.Geometry?.BoundingBox ||
      line.Geometry.BoundingBox.Top === undefined || line.Geometry.BoundingBox.Left === undefined ||
      !line.Geometry.BoundingBox.Height)) return lines.map(line => line.Text!);

  const positioned = lines.map(line => {
    const box = line.Geometry!.BoundingBox!;
    return { text: line.Text!, page: line.Page ?? 1, left: box.Left!,
      center: box.Top! + box.Height! / 2, height: box.Height! };
  }).sort((a, b) => a.page - b.page || a.center - b.center || a.left - b.left);
  const rows: (typeof positioned)[] = [];
  for (const line of positioned) {
    const row = rows[rows.length - 1];
    const anchor = row?.[0];
    if (anchor && anchor.page === line.page &&
        Math.abs(anchor.center - line.center) <= Math.min(anchor.height, line.height) / 2) {
      row.push(line);
    } else rows.push([line]);
  }
  return rows.map(row => row.sort((a, b) => a.left - b.left).map(line => line.text).join(' | '));
}
