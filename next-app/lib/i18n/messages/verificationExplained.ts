import { defineMessages } from "../core";

/**
 * WHY WE ASK, AND WHAT WE KEEP (OSO-1577): the two boxes at the foot of
 * Indstillinger → Verificering, on the web and in the app (which imports this
 * file), in plain words.
 *
 * EVERY SENTENCE HERE IS A PROMISE ABOUT THE CODE. Before rewording one, read
 * what it describes:
 *  - MitID: `routes/v1/registrations.ts` asks for scope `openid`, takes the
 *    token's `sub` (Idura's number) and `uuid` (MitID's) and stores only an
 *    HMAC of each (`mitid_cpr_hash`, whose name is older than the facts: it
 *    never held a CPR number; and `mitid_uuid_links`).
 *  - The meeting: `routes/v1/identity-verification.ts` stores an HMAC of the
 *    CPR number, never the number; the request keeps its reason and when the
 *    consent was given.
 *  - Removing: `clearMitidVerification` and the grant's revoke erase the code.
 *
 * The mail that announces the rule says the same, shorter
 * (`backend/src/messages/mail.ts`, `verificationAnnouncement*`).
 *
 * Greenlandic is English until its review round, as in `verificationGate.ts`.
 */
const en = {
  whyHeading: "Why verify at all?",
  whyIntro:
    "Theta should be a place where there is a fellow citizen at the other end. So we ask everyone to show that they are a real person before they write, react or join a group.",
  why1Title: "Fewer fake profiles",
  why1Body:
    "On other platforms a large share of the profiles are fake. They are used to sow division, push extreme content, commit fraud and influence elections. That is much harder when every account belongs to one real person.",
  why2Title: "One person, one account",
  why2Body:
    "Someone who is removed for breaking the rules can't simply make a new account and carry on.",
  why3Title: "Safety without surveillance",
  why3Body:
    "The alternative to verifying people is to screen far more of what is written in the communities. We would rather not.",
  why4Title: "We don't know who you are",
  why4Body:
    "Verifying doesn't mean we know who you are. We only know that you are somebody, and that you have one verified account. That holds unless you turn on Confirmed name yourself.",
  dataHeading: "What do we do with your information?",
  data1Title: "When you use MitID",
  data1Body:
    "You sign in at MitID through our supplier Idura. We don't get your CPR number or your address. We get two random numbers that belong to your MitID, one from MitID and one from Idura, your date of birth and your name. A number could look like this: 59fe44f8-cfb7-4b8c-a335-e9dd4e08122e. We don't keep the numbers. We turn each into a one-way code and keep only the codes. There are two so that we can still recognise your MitID if we change supplier. We use your date of birth only to check that you are 18 or older, and we don't keep it. We keep your name only if you turn on Confirmed name yourself, and only while it is on.",
  data2Title: "What is a one-way code?",
  data2Body:
    "A one-way code (also called one-way encryption, or hashing) is a calculation that turns a number into a long row of characters. The same number always gives the same code, but nobody can work backwards from the code to the number. It is a little like a fingerprint: you can see whether two prints match, but you can't tell from the print whose it is.",
  data3Title: "What do we use the code for?",
  data3Body:
    "One thing only. If somebody tries to verify another account with the same MitID, we can see that the code is already there and say no. That happens without us knowing who either person is.",
  data4Title: "If you are verified in a video meeting",
  data4Body:
    "In the meeting a member of Theta's staff sees the CPR number on your passport or driving licence. The number is turned into a one-way code straight away, and we keep only the code. The number itself is not kept, and you don't send us a picture of your ID. We also keep your reason for not using MitID and the time you gave your consent.",
  data5Title: "What can other people see?",
  data5Body:
    "A badge on your profile showing that you are verified. If you turn on Confirmed name, others also see a blue badge by your name. Only you see your full name.",
  data6Title: "If you change your mind",
  data6Body:
    "Your MitID belongs to the account you verified, and doesn't move to another account by itself. If it needs to move, write to support@theta.dk. If you delete your account, we keep the code for 30 days, so it can't be used on a new account straight away, and then we delete it. If a verification from Theta is withdrawn, we delete that code at once.",
};

export default defineMessages({
  da: {
    whyHeading: "Hvorfor skal man overhovedet verificere sig?",
    whyIntro:
      "Theta skal være et sted, hvor der sidder en medborger i den anden ende. Derfor beder vi alle om at vise, at de er et rigtigt menneske, før de skriver, reagerer eller bliver medlem af en gruppe.",
    why1Title: "Færre falske profiler",
    why1Body:
      "På andre platforme er en stor del af profilerne falske. De bliver brugt til at så splid, sprede ekstremt indhold, svindle og påvirke valg. Det er meget sværere, når hver konto hører til ét rigtigt menneske.",
    why2Title: "Én person, én konto",
    why2Body:
      "Bliver nogen udelukket for at bryde reglerne, kan de ikke bare oprette en ny konto og fortsætte.",
    why3Title: "Tryghed uden overvågning",
    why3Body:
      "Alternativet til at verificere brugerne er at gennemse langt mere af det, der bliver skrevet i fællesskaberne. Det vil vi helst undgå.",
    why4Title: "Vi ved ikke, hvem du er",
    why4Body:
      "Verificering betyder ikke, at vi ved, hvem du er. Vi ved bare, at du er nogen, og at du har én verificeret konto. Det gælder, medmindre du selv slår Bekræftet navn til.",
    dataHeading: "Hvad gør vi med dine oplysninger?",
    data1Title: "Når du bruger MitID",
    data1Body:
      "Du logger ind hos MitID gennem vores leverandør Idura. Vi får ikke dit CPR-nummer eller din adresse. Vi får to tilfældige numre, der hører til dit MitID, et fra MitID og et fra Idura, din fødselsdato og dit navn. Et nummer kunne se sådan ud: 59fe44f8-cfb7-4b8c-a335-e9dd4e08122e. Numrene gemmer vi ikke. Vi laver hvert af dem om til en envejskode og gemmer kun koderne. Der er to, så vi stadig kan genkende dit MitID, hvis vi skifter leverandør. Fødselsdatoen bruger vi kun til at se, at du er fyldt 18 år, og den gemmer vi ikke. Dit navn gemmer vi kun, hvis du selv slår Bekræftet navn til, og kun så længe det er slået til.",
    data2Title: "Hvad er en envejskode?",
    data2Body:
      "En envejskode (også kaldet envejskryptering eller hashing) er en regnemetode, der laver et nummer om til en lang række tegn. Det samme nummer giver altid den samme kode, men man kan ikke regne baglæns fra koden til nummeret. Det minder om et fingeraftryk: Man kan se, om to aftryk er ens, men man kan ikke se på aftrykket, hvem det tilhører.",
    data3Title: "Hvad bruger vi koden til?",
    data3Body:
      "Kun til én ting. Prøver nogen at verificere en konto mere med det samme MitID, kan vi se, at koden findes i forvejen, og sige nej. Det sker, uden at vi ved, hvem nogen af personerne er.",
    data4Title: "Hvis du bliver verificeret i et videomøde",
    data4Body:
      "I mødet ser en medarbejder hos Theta CPR-nummeret på dit pas eller kørekort. Nummeret bliver lavet om til en envejskode med det samme, og vi gemmer kun koden. Selve nummeret bliver ikke gemt, og du sender os ikke et billede af din legitimation. Vi gemmer også din begrundelse for ikke at bruge MitID og tidspunktet for dit samtykke.",
    data5Title: "Hvad kan andre se?",
    data5Body:
      "Et mærke på din profil, der viser, at du er verificeret. Slår du Bekræftet navn til, ser andre også et blåt mærke ved dit navn. Dit fulde navn ser kun du.",
    data6Title: "Hvis du fortryder",
    data6Body:
      "Dit MitID hører til den konto, du verificerede, og kan ikke flyttes til en anden konto af sig selv. Skal det flyttes, så skriv til support@theta.dk. Sletter du din konto, gemmer vi koden i 30 dage, så den ikke kan bruges på en ny konto med det samme, og derefter sletter vi den. Bliver en verificering fra Theta trukket tilbage, sletter vi den kode med det samme.",
  },
  en,
  // A first draft (2026-11-30) for the translator; Danish to readers until she has reviewed it.
  kl: {
    whyHeading: "Sooq kinaassuseq uppernarsarneqartariaqarpa?",
    whyIntro: "Theta tassaassaaq innuttaasup naatsorsuutigisinnaasaa. Taamaattumik kikkut tamaasa qinnuigisarpagut kinaanertik uppernarsassagaat, allatsigatik, qisuariartigatik imaluunniit eqimattami ilaasortanngortigatik.",
    why1Title: "Profilit salloqittaatit ikinnerusut",
    why1Body: "Platformini allani profilit ilarpassui salloqittaataapput. Aaqqiagiinnginnermik pilersitsiniutitut, imarisanik ingasattajaartorujussuarnik siaruarterinissamut, peqquserlunnermut toqqaanissamillu sunniiniarnermut atorneqartarput. Tamakku ajornakusoornerulissapput konto tamarmik inuttaveqarunik.",
    why2Title: "Inuk ataaseq, konto ataaseq",
    why2Body: "Malittarisassanik unioqqutitsineq pissutigalugu mattussisoqarpat, kontomik nutaamik pilersitsiinnarluni ingerlaqqittoqarsinnaanngilaq.",
    why3Title: "Toqqissisimaneq nakkutiginninnertaqanngitsoq",
    why3Body: "Atuisut uppernarsanngikkutsigit, peqatigiinnerni allanneqartut annertunerujussuarmik misissortariaqassavavut. Tamanna pinaveersaarusupparput.",
    why4Title: "Kinaanerit ilisimanngilarput",
    why4Body: "Verificering betyder ikke, at vi ved, hvem du er. Vi ved bare, at du er nogen, og at du har én verificeret konto. Det gælder, medmindre du selv slår Bekræftet navn til.",
    dataHeading: "Paasissutissat ilinnut tunngasut susarpagut?",
    data1Title: "MitID atorukku",
    data1Body: "Pilersuisorput Idura aqqutigalugu MitID-mut isertarputit. Atit, najukkat inuup-normualuunniit pissanngilagut. Normu nalaatsortoq MitID-nut atasoq pissavarput. Soorlu imatut isikkoqarsinnaavoq: 59fe44f8-cfb7-4b8c-a335-e9dd4e08122e. Normu taanna toqqussanngilarput. Kodimut utertinneqarsinnaanngitsumut allanngortissavarput kodilu kisiat toqqorlugu.",
    data2Title: "Kodi utertinneqarsinnaanngitsoq suua?",
    data2Body: "Kodi utertinneqarsinnaanngitsoq (aamma paasiuminaallisakkamik hashingimilluunniit taaneqartartoq) kisitsinermi periaasaavoq, naqinnerpassuit atorlugit normuliuutaasoq. Normu taannaaguni kodilimik assinganik pilersitsiuaannarpoq, utimullu kodimiit normumut kisinneqarsinnaanani. Inussat ipaasaanut assinguvoq: ipaasat marluk assigiinnersut takuneqarsinnaapput ipaasamili takuneqarsinnaanngilaq kiap piginerai.",
    data3Title: "Kodi sumut atortarparput?",
    data3Body: "Ataasiinnaq. MitID taanna atorlugu kontomik allamik uppernarsaaniartoqarpat, takusinnaavarput kodi atuutereernersoq itigartillugulu. Tamanna pissaaq kina taamaaliornersoq takusinnaanatigu.",
    data4Title: "Videokkut ataatsimiinnermi uppernarsarneqaruit",
    data4Body: "Sulisup Thetameersup naapinnerani taassuma passinniittoq biilernermulluunniit allagartanniittoq inuup normua takussavaa. Normu ingerlaannaq kodimut utertinneqarsinnaanngitsumut allanngortinneqassaaq, kodilu kisiat toqqussavarput. Normutaa toqqorneqassanngilaq aamma kinaassutsimut ilisarnaatinni asseq nassiutissanngilat. Aamma sooq MitID-mik atuinnginninnut peqqutit toqqussavarput akuersissuteqarnerpillu ullua.",
    data5Title: "Allat suna takusinnaavaat?",
    data5Body: "Et mærke på din profil, der viser, at du er verificeret. Slår du Bekræftet navn til, ser andre også et blåt mærke ved dit navn. Dit fulde navn ser kun du.",
    data6Title: "Peqqissimiguit",
    data6Body: "Dit MitID hører til den konto, du verificerede, og kan ikke flyttes til en anden konto af sig selv. Skal det flyttes, så skriv til support@theta.dk. Sletter du din konto, gemmer vi koden i 30 dage, så den ikke kan bruges på en ny konto med det samme, og derefter sletter vi den. Bliver en verificering fra Theta trukket tilbage, sletter vi den kode med det samme.",
  },
  klPending: [
    "why4Body",
    "data5Body",
    "data6Body",
    "data2Title",
    "data2Body",
    "data4Body",
    "data1Body",
  ],
});
