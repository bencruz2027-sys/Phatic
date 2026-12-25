// Words you may want to change live here.

export const STATUSES = ['studying', 'working', 'chilling', 'sleeping', 'happy', 'working out',
  'eating', 'reading', 'brainstorming', 'in-meeting', 'tired', 'bored', 'sad', 'excited',
  'anxious', 'missing you'];

export const CLOSENESS = {
  romantic: 'Romantic',
  family: 'Close family',
  friend: 'Medium-close',
};

// The wave button moves to the next language each time their status changes.
export const WAVES = {
  romantic: [['en', 'Send love'], ['es', 'Mandar besos'], ['fil', 'Mahal kita']],
  family: [['en', 'Send a hug'], ['es', 'Mandar un abrazo'], ['fil', 'Yakap']],
  friend: [['en', 'Send a wave'], ['es', 'Mandar saludos'], ['fil', 'Kumusta']],
};

export const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

const MONTHS = ['Jan.', 'Feb.', 'Mar.', 'Apr.', 'May', 'June', 'July', 'Aug.', 'Sept.', 'Oct.', 'Nov.', 'Dec.'];
export const longDate = (d = new Date()) => `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;

export function ago(iso) {
  const min = Math.floor((Date.now() - new Date(iso)) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 60 * 24) return `${Math.floor(min / 60)} hr ago`;
  return longDate(new Date(iso));
}
