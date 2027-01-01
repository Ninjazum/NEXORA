// Languages for customer-facing text (LeadPilot form, reply footer). The AI itself understands and answers in ANY
// language; these are the fixed UI strings. Unknown codes fall back to English.
export const LANG_CODE = /^[a-z]{2}$/;
export const normLang = (x, fallback = "en") => {
  const c = String(x || "").toLowerCase().trim().slice(0, 2);
  return LANG_CODE.test(c) ? c : fallback;
};

export const WIDGET = {
  bg: { name: "Име", email: "Имейл", phone: "Телефон", msg: "Вашето запитване", send: "Изпрати", ok: "Благодарим! Ще ви отговорим скоро.", err: "Не успяхме да изпратим. Опитайте отново или се обадете.", privacy: "Данните се използват само за отговор на запитването." },
  en: { name: "Name", email: "Email", phone: "Phone", msg: "Your inquiry", send: "Send", ok: "Thank you! We will reply soon.", err: "Could not send. Please try again or call us.", privacy: "Your data is used only to answer your inquiry." },
  de: { name: "Name", email: "E-Mail", phone: "Telefon", msg: "Ihre Anfrage", send: "Senden", ok: "Vielen Dank! Wir melden uns bald.", err: "Senden fehlgeschlagen. Bitte erneut versuchen oder anrufen.", privacy: "Ihre Daten werden nur zur Beantwortung Ihrer Anfrage verwendet." },
  fr: { name: "Nom", email: "E-mail", phone: "Téléphone", msg: "Votre demande", send: "Envoyer", ok: "Merci ! Nous vous répondrons bientôt.", err: "Échec de l'envoi. Réessayez ou appelez-nous.", privacy: "Vos données servent uniquement à répondre à votre demande." },
  es: { name: "Nombre", email: "Correo", phone: "Teléfono", msg: "Su consulta", send: "Enviar", ok: "¡Gracias! Le responderemos pronto.", err: "No se pudo enviar. Inténtelo de nuevo o llámenos.", privacy: "Sus datos solo se usan para responder a su consulta." },
  it: { name: "Nome", email: "E-mail", phone: "Telefono", msg: "La sua richiesta", send: "Invia", ok: "Grazie! Le risponderemo presto.", err: "Invio non riuscito. Riprovi o ci chiami.", privacy: "I suoi dati servono solo a rispondere alla richiesta." },
  pt: { name: "Nome", email: "E-mail", phone: "Telefone", msg: "O seu pedido", send: "Enviar", ok: "Obrigado! Responderemos em breve.", err: "Não foi possível enviar. Tente novamente ou ligue-nos.", privacy: "Os seus dados são usados apenas para responder ao pedido." },
  nl: { name: "Naam", email: "E-mail", phone: "Telefoon", msg: "Uw vraag", send: "Verzenden", ok: "Bedankt! We antwoorden snel.", err: "Verzenden mislukt. Probeer opnieuw of bel ons.", privacy: "Uw gegevens worden alleen gebruikt om uw vraag te beantwoorden." },
  ro: { name: "Nume", email: "E-mail", phone: "Telefon", msg: "Solicitarea dvs.", send: "Trimite", ok: "Mulțumim! Vă răspundem în curând.", err: "Trimiterea a eșuat. Încercați din nou sau sunați-ne.", privacy: "Datele sunt folosite doar pentru a răspunde solicitării." },
  ru: { name: "Имя", email: "E-mail", phone: "Телефон", msg: "Ваш запрос", send: "Отправить", ok: "Спасибо! Мы скоро ответим.", err: "Не удалось отправить. Попробуйте снова или позвоните.", privacy: "Данные используются только для ответа на запрос." },
  uk: { name: "Ім'я", email: "E-mail", phone: "Телефон", msg: "Ваш запит", send: "Надіслати", ok: "Дякуємо! Ми скоро відповімо.", err: "Не вдалося надіслати. Спробуйте ще раз або зателефонуйте.", privacy: "Дані використовуються лише для відповіді на запит." },
  pl: { name: "Imię", email: "E-mail", phone: "Telefon", msg: "Twoje zapytanie", send: "Wyślij", ok: "Dziękujemy! Wkrótce odpowiemy.", err: "Nie udało się wysłać. Spróbuj ponownie lub zadzwoń.", privacy: "Dane służą wyłącznie do odpowiedzi na zapytanie." },
  tr: { name: "Ad", email: "E-posta", phone: "Telefon", msg: "Talebiniz", send: "Gönder", ok: "Teşekkürler! Yakında yanıt vereceğiz.", err: "Gönderilemedi. Tekrar deneyin veya bizi arayın.", privacy: "Verileriniz yalnızca talebinizi yanıtlamak için kullanılır." },
  el: { name: "Όνομα", email: "Email", phone: "Τηλέφωνο", msg: "Το αίτημά σας", send: "Αποστολή", ok: "Ευχαριστούμε! Θα απαντήσουμε σύντομα.", err: "Η αποστολή απέτυχε. Δοκιμάστε ξανά ή καλέστε μας.", privacy: "Τα δεδομένα χρησιμοποιούνται μόνο για την απάντηση." },
  sr: { name: "Ime", email: "E-pošta", phone: "Telefon", msg: "Vaš upit", send: "Pošalji", ok: "Hvala! Uskoro ćemo odgovoriti.", err: "Slanje nije uspelo. Pokušajte ponovo ili nas pozovite.", privacy: "Podaci se koriste samo za odgovor na upit." },
  mk: { name: "Име", email: "Е-пошта", phone: "Телефон", msg: "Вашето барање", send: "Испрати", ok: "Ви благодариме! Наскоро ќе одговориме.", err: "Испраќањето не успеа. Обидете се повторно или јавете се.", privacy: "Податоците се користат само за одговор на барањето." },
};
export const widgetStrings = (lang) => WIDGET[normLang(lang)] || WIDGET.en;

const FOOTER = {
  bg: "Ако не желаете повече съобщения от нас, отговорете с „стоп“.",
  en: 'If you prefer not to receive further messages, reply with "stop".',
  de: "Wenn Sie keine weiteren Nachrichten wünschen, antworten Sie mit „Stopp“.",
  fr: "Si vous ne souhaitez plus recevoir de messages, répondez « stop ».",
  es: "Si no desea recibir más mensajes, responda «stop».",
  it: "Se non desidera ricevere altri messaggi, risponda «stop».",
  pt: "Se não quiser receber mais mensagens, responda «stop».",
  nl: 'Wilt u geen berichten meer ontvangen, antwoord dan met "stop".',
  ro: "Dacă nu mai doriți mesaje de la noi, răspundeți cu „stop”.",
  ru: "Если вы не хотите получать сообщения, ответьте «стоп».",
  uk: "Якщо ви не бажаєте отримувати повідомлення, відповідайте «стоп».",
  pl: "Jeśli nie chcesz otrzymywać kolejnych wiadomości, odpowiedz „stop”.",
  tr: "Başka mesaj almak istemiyorsanız “stop” yazarak yanıtlayın.",
  el: "Αν δεν θέλετε άλλα μηνύματα, απαντήστε «stop».",
  sr: "Ako ne želite više poruka, odgovorite sa „stop”.",
  mk: "Ако не сакате повеќе пораки, одговорете со „стоп“.",
};
export const optOutFooter = (lang) => `\n\n—\n${FOOTER[normLang(lang)] || FOOTER.en}`;
const SUBJECT = { bg: "Относно вашето запитване", en: "Re: your inquiry", de: "Ihre Anfrage", fr: "Votre demande", es: "Su consulta", it: "La sua richiesta", ro: "Solicitarea dvs.", ru: "Ваш запрос", tr: "Talebiniz", el: "Το αίτημά σας", pl: "Twoje zapytanie", uk: "Ваш запит", nl: "Uw vraag", pt: "O seu pedido", sr: "Vaš upit", mk: "Вашето барање" };
export const replySubject = (lang) => SUBJECT[normLang(lang)] || SUBJECT.en;
