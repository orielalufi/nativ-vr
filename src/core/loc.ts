// All player-facing text. Hebrew only; approved Latin exceptions: "MADE BY ALUFI" branding and "alufi".
export const T: Record<string, string> = {
  title: 'נתיב', subtitle: 'ישראל על ההגה', made_by: 'MADE BY ALUFI', credit: 'נוצר על ידי alufi',
  edition: 'מהדורת ריאליזם 3.0',
  enter_vr: 'כניסה למציאות מדומה', desktop: 'שחק במסך המחשב', vr_unsupported: 'הדפדפן לא תומך במציאות מדומה — אפשר לשחק במסך',
  load_car: 'מכינים את הרכב', load_city: 'טוענים את העיר', load_traffic: 'מכינים את התנועה', load_drive: 'מכינים את חוויית הנהיגה',
  menu_start: 'התחל לנהוג', menu_free: 'נהיגה חופשית', menu_lessons: 'שיעורי נהיגה', menu_test: 'טסט',
  menu_garage: 'מוסך', menu_settings: 'הגדרות', menu_resume: 'המשך', menu_recover: 'חילוץ הרכב',
  rec_title: 'הרכב תקוע?', rec_road: 'חזרה לכביש', rec_repair: 'תיקון הרכב', rec_retry: 'ניסיון מחדש',
  rec_last: 'המשך מהנקודה האחרונה', rec_garage: 'חזרה למוסך', rec_close: 'סגירה',
  press_brake_to_start: 'לחצו על הבלם ואז על כפתור ההתנעה', select_park_to_start: 'החזירו את הבורר לחניה כדי להתניע',
  cannot_off_moving: 'אי אפשר לכבות בזמן נסיעה', no_energy: 'נגמר הדלק', start_first: 'קודם מתניעים את הרכב',
  press_brake: 'לחצו על הבלם', stop_before_park: 'עצרו לגמרי לפני חניה', stop_before_reverse: 'עצרו לגמרי לפני לאחור',
  stop_before_drive: 'עצרו לגמרי לפני נסיעה', needs_power: 'הפעילו חשמל לפני כן', needs_acc: 'הפעילו חשמל לפני כן',
  stop_before_door: 'עצרו לפני פתיחת הדלת', cruise_conditions: 'בקרת שיוט פועלת רק בנסיעה קדימה', cruise_min_speed: 'בקרת שיוט מ־30 קמ״ש',
  hand_lost: 'מעקב היד אבד — ההגה נשמר יציב', controller_lost: 'השלט אינו מזוהה — הנסיעה הושהתה',
  release_trigger: 'שחררו את ההדק כדי להמשיך', recentered: 'תנוחת הנהיגה מורכזה', paused: 'הנסיעה הושהתה',
  mode_sim: 'מצב סימולטור — אחיזה בהגה', mode_comfort: 'מצב נוח — ג׳ויסטיק והדקים',
  ext_service_open: 'השירות נפתח מחוץ למשחק. חזור לנתיב כשתסיים.', ext_service_blocked: 'הדפדפן חסם את פתיחת השירות. אפשרו חלונות קופצים ונסו שוב.',
  repaired: 'הרכב תוקן', damage_engine: 'תקלה במנוע — סעו למוסך', damage_light: 'פנס שבור',
};
export function t(key: string, ...args: (string | number)[]): string {
  let s = T[key] ?? '…';
  for (const a of args) s = s.replace('%s', String(a));
  return s;
}
