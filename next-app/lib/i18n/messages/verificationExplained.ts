import { defineMessages } from "../core";

/**
 * WHY WE ASK, AND WHAT WE KEEP (OSO-1577): the two boxes at the foot of
 * Indstillinger → Verificering, on the web and in the app (which imports this
 * file), in plain words.
 *
 * EVERY SENTENCE HERE IS A PROMISE ABOUT THE CODE. Before rewording one, read
 * what it describes:
 *  - MitID: `routes/v1/registrations.ts` asks for scope `openid`, takes the
 *    token's `sub` and stores only an HMAC of it (`mitid_cpr_hash`; the name
 *    is older than the facts, it never held a CPR number).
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
    "Verifying doesn't mean we know who you are. We only know that you are somebody, and that you have one verified account.",
  dataHeading: "What do we do with your information?",
  data1Title: "When you use MitID",
  data1Body:
    "You sign in at MitID through our supplier Idura. We don't get your name, your address or your CPR number. We only get a random number that belongs to your MitID. It could look like this: 59fe44f8-cfb7-4b8c-a335-e9dd4e08122e. We don't keep that number. We turn it into a one-way code and keep only the code.",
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
    "Only a badge on your profile showing that you are verified.",
  data6Title: "If you change your mind",
  data6Body:
    "If you remove your MitID verification under Settings › Verification, we delete the code after 30 days, so the wait before your MitID can move to another account holds. The same goes if you delete your account. If a verification from Theta is withdrawn, we delete that code at once.",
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
      "Verificering betyder ikke, at vi ved, hvem du er. Vi ved bare, at du er nogen, og at du har én verificeret konto.",
    dataHeading: "Hvad gør vi med dine oplysninger?",
    data1Title: "Når du bruger MitID",
    data1Body:
      "Du logger ind hos MitID gennem vores leverandør Idura. Vi får ikke dit navn, din adresse eller dit CPR-nummer. Vi får kun et tilfældigt nummer, der hører til dit MitID. Det kunne se sådan ud: 59fe44f8-cfb7-4b8c-a335-e9dd4e08122e. Det nummer gemmer vi ikke. Vi laver det om til en envejskode og gemmer kun koden.",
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
      "Kun et mærke på din profil, der viser, at du er verificeret.",
    data6Title: "Hvis du fortryder",
    data6Body:
      "Fjerner du din MitID-verificering under Indstillinger › Verificering, sletter vi koden efter 30 dage, så ventetiden på at flytte din MitID til en anden konto gælder. Det samme gælder, hvis du sletter din konto. Bliver en verificering fra Theta trukket tilbage, sletter vi den kode med det samme.",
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
    why4Body: "Uppernarsaaneq isumaqanngilaq kinaanerit nalunngikkipput. Taamaallaat nalunngilarput arlaannut ilaasutit kontoqarlutillu uppernarsakkamik.",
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
    data5Body: "Profilinni uppernarsarneqarsimanerit taamaallaat takuneqarsinnaavoq.",
    data6Title: "Peqqissimiguit",
    data6Body: "Fjerner du din MitID-verificering under Indstillinger › Verificering, sletter vi koden efter 30 dage, så ventetiden på at flytte din MitID til en anden konto gælder. Det samme gælder, hvis du sletter din konto. Bliver en verificering fra Theta trukket tilbage, sletter vi den kode med det samme.",
  },
  klPending: [
    "data6Body",
    "data2Title",
    "data2Body",
    "data4Body",
    "data1Body",
  ],
});
