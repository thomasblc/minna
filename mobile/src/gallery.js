// Design review only: `--gallery` (launch argument) opens the chat with one of each card, filled with
// made-up data, so the look can be checked without models (the simulator cannot load them) and without
// touching anyone's real contacts, messages or calendar. Never used in a normal launch.
export function galleryItems (gallery = 'cards') {
  const at = (d, h, m = 0) => { const x = new Date(); x.setDate(x.getDate() + d); x.setHours(h, m, 0, 0); return x.toISOString() }
  const chat = [
    { k: 'user', text: 'What is the weather like here today?' },
    {
      k: 'jarvis',
      text: 'Sunny and 24 degrees in Limassol, with rain likely on Friday.',
      ms: 1400,
      tools: ['get_weather'],
      cards: [{
        type: 'weather', place: 'Limassol', now: { desc: 'Clear sky', sky: 'sun', temp: 24 },
        days: [
          { label: 'Today', sky: 'sun', rain: 0, min: 17, max: 25, desc: 'Clear' },
          { label: 'Thursday', sky: 'partly', rain: 10, min: 16, max: 23, desc: 'Partly cloudy' },
          { label: 'Friday', sky: 'rain', rain: 70, min: 15, max: 19, desc: 'Rain' }
        ]
      }]
    },
    { k: 'user', text: "What is Alex's number?" },
    {
      k: 'jarvis', text: "Alex Morgan's mobile is +357 99 123 456.", ms: 900, tools: ['find_contact'],
      cards: [{ type: 'contact', name: 'Alex Morgan', phones: ['+357 99 123 456'], emails: ['alex@example.com'], birthday: '14 March' }]
    },
    { k: 'user', text: 'Text Alex I am on my way' },
    { k: 'jarvis', text: 'Here is the message to Alex.', pending: { app: 'sms', to: 'Alex Morgan', handle: '+357 99 123 456', text: "I'm on my way" } },
    { k: 'user', text: 'Put lunch with Sam on Friday at 1 pm' },
    { k: 'jarvis', pending: { app: 'calendar', kind: 'create', to: 'Jarvis Test', title: 'Lunch with Sam', start: at(2, 13), end: at(2, 14), place: 'Old Port' } },
    { k: 'user', text: 'What is on my calendar tomorrow?' },
    {
      k: 'jarvis', text: 'Two things tomorrow, the first at 9:30.', ms: 1100, tools: ['read_calendar'],
      cards: [{ type: 'events', title: 'Tomorrow', items: [{ title: 'Design review', start: at(1, 9, 30), end: at(1, 10, 30), calendar: 'Work' }, { title: 'Gym', start: at(1, 18), end: at(1, 19), place: 'City gym' }] }]
    }
  ]
  return gallery === 'empty' ? [] : chat
}
