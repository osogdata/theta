import { defineMessages } from "../core";

/**
 * BRUGERVEJLEDNING (OSO-1719), `/om/brugervejledning`: seven short guides
 * with screenshots from the web and the app. Steps are a little markdown
 * (`**bold**` for what is on a button, `[text](#anchor)` for another guide),
 * drawn by `FaqText`.
 *
 * THE STEPS DESCRIBE REAL SCREENS (CONVENTIONS.md "The user guide"). A PR
 * that renames a label named here in bold turns CI User guide red; one that
 * touches a screen in `app/om/brugervejledning/sources.json` gets a notice.
 * Either way, update the step and its screenshot when they no longer match.
 *
 * Keys are named guide + platform + step: `findWeb1` is the web's first
 * step of "find groups", `findStep2` a step both platforms share.
 */
const da = {
  title: "Brugervejledning: Sådan kommer du i gang",
  description:
    "Korte guides med billeder: find grupper, opret en gruppe, inviter folk, opret en begivenhed, start en gruppebesked og en chat for gruppen, og bliv verificeret.",
  intro:
    "Syv korte guides til det, de fleste gør først på Theta. Vælg, om du bruger Theta på computeren eller i appen, så passer billederne til det, du ser.",
  platformLabel: "Vis vejledningen for",
  platformWeb: "På computeren",
  platformApp: "I appen",
  contents: "Indhold",
  ringHint: "Ringen på billederne viser, hvor du skal klikke eller trykke.",
  beforeTitle: "Før du starter",
  beforeBody:
    "Alle kan finde grupper og læse med i de åbne. For at blive medlem, oprette noget, invitere og skrive skal du være verificeret, så vi ved, at du er et rigtigt menneske. [Sådan bliver du verificeret](#verificering)",
  toContents: "Til indholdet",

  // 1. Find grupper
  findTitle: "Sådan finder du grupper",
  findIntro:
    "På Theta mødes man i grupper: en forening, en opgang, en haveklub. Sådan finder du dem, der passer til dig.",
  findWeb1: "Klik på **Udforsk grupper** i menuen til venstre.",
  findApp1: "Tryk på **Grupper** nederst, og tryk så på kompasset øverst: **Udforsk grupper**.",
  findStep2:
    "Skriv et navn, et sted eller et emne i søgefeltet. Vælg **Kort**, hvis du hellere vil se grupperne i nærheden af dig.",
  findWeb3: "Klik på en gruppe for at se den, og klik på **Bliv medlem**. Er gruppen privat, klikker du på **Anmod om adgang**, og gruppens administratorer svarer på din anmodning.",
  findApp3: "Tryk på en gruppe for at se den, og tryk på **Bliv medlem**. Er gruppen privat, trykker du på **Anmod om at blive medlem**, og gruppens administratorer svarer på din anmodning.",
  findNote: "Skjulte grupper kan ikke findes. Dem kommer man kun ind i med en invitation.",

  // 2. Opret en gruppe
  createTitle: "Sådan opretter du en gruppe",
  createIntro:
    "Det tager et par minutter. Vælg **Trin for trin**, så bliver du ført igennem det hele, ét spørgsmål ad gangen.",
  createWeb1: "Klik på **+** ud for Grupper i menuen til venstre.",
  createWebExplore: "Eller gå til **Udforsk grupper**, og klik på **Opret gruppe**.",
  createApp1: "Tryk på **Grupper** nederst, og tryk på **+** øverst.",
  createStep2:
    "Vælg **Trin for trin**. Ved du allerede, hvad du vil, kan du vælge **Hurtig oprettelse**, som er én formular.",
  createStep3: "Vælg, hvilken slags gruppe det er, og giv den et navn og gerne et billede.",
  createStep4: "Vælg, hvem der skal kunne finde og læse gruppen: **Offentlig**, **Privat** eller **Skjult**. Theta foreslår et valg ud fra, hvilken slags gruppe det er.",
  createStep5: "Gå resten af trinene igennem: hvor gruppen hører til, hvilke funktioner den skal have (fx en gruppechat), og hvilke regler der gælder. Til sidst ser du det hele samlet og opretter gruppen.",
  createStep6: "Bagefter viser Theta, hvordan du inviterer folk. Se også [Sådan inviterer du folk](#inviter).",

  // 3. Inviter folk
  inviteTitle: "Sådan inviterer du folk til din gruppe",
  inviteIntro: "Det nemmeste er at sende gruppens link til dem, du gerne vil have med.",
  inviteWeb1: "Gå til gruppen, og klik på **Del**.",
  inviteApp1: "Gå til gruppen, og tryk på del-knappen ved siden af klokken.",
  inviteWeb2: "Klik på **Kopiér link**, og send linket i en mail, en sms eller hvor du ellers taler med folk. Eller klik på **Send som besked** for at sende det til nogen på Theta.",
  inviteApp2: "Tryk på **Kopiér link**, og send linket med sms, mail eller en anden app. Eller tryk på **Send som besked** for at sende det til nogen på Theta.",
  inviteWeb3: "Må du invitere, kan du også klikke på **Inviter til gruppen** i samme menu og derefter på **Opret link**. Med det link bliver folk medlem med det samme, også i en privat gruppe. Står de ved siden af dig, så klik på **QR-kode**, og lad dem scanne den.",
  inviteApp3: "Må du invitere, kan du også trykke på **Inviter til gruppen** i samme menu, derefter på **Opret link** og så på **Del link**. Med det link bliver folk medlem med det samme, også i en privat gruppe. Står de ved siden af dig, så tryk på **QR-kode**, og lad dem scanne den.",
  inviteStep4: "Vil du invitere en bestemt person, også en, der ikke er på Theta endnu? Det kan administratorerne under **Admin** › **Invitationer** › **Inviter en person**.",
  inviteNote: "I private og skjulte grupper bestemmer administratorerne, hvem der må invitere. Fra start er det kun administratorerne. Det ændres under **Admin** › **Invitationer**.",

  // 4. Opret en begivenhed
  eventTitle: "Sådan opretter du en begivenhed",
  eventIntro:
    "En begivenhed er noget, der sker på et bestemt tidspunkt: en arbejdsdag, et møde, en fest. Folk kan se den og svare, om de kommer.",
  eventWeb1: "Klik på **+** ud for Begivenheder i menuen til venstre.",
  eventWeb2: "Eller gå til **Udforsk begivenheder**, og klik på **Opret begivenhed**.",
  eventApp1: "Tryk på **Begivenheder** nederst, og tryk på **+** øverst.",
  eventWebGroup:
    "Eller start i gruppen: vælg fanen **Begivenheder**, og klik på **Opret**. Så er gruppen valgt på forhånd.",
  eventAppGroup:
    "Eller start i gruppen: vælg fanen **Begivenheder**, og tryk på **Opret**. Så er gruppen valgt på forhånd.",
  eventStepType:
    "Vælg **Begivenhedstype**. En **Gruppebegivenhed** hører til en eller flere af dine grupper. En **Personlig** begivenhed hører ikke til nogen gruppe.",
  eventWebLast: "Skriv navn, tidspunkt og sted, og klik på **Opret begivenhed**.",
  eventAppLast: "Skriv navn, tidspunkt og sted, og tryk på **Opret** øverst.",
  eventNote:
    "En personlig begivenhed deler du med et link. Under **Hvem kan finde den?** vælger du, om kun dem med linket kan se den, eller om den også vises på Theta.",

  // 5. Start en gruppebesked
  dmTitle: "Sådan starter du en gruppebesked",
  dmIntro:
    "En gruppebesked er en samtale under **Beskeder** med de personer, du selv vælger. Den hører ikke til en gruppe, så kun dem, der er med i samtalen, kan læse den.",
  dmWeb1: "Gå til **Beskeder**, og klik på **Ny besked**.",
  dmApp1: "Gå til **Beskeder**, og tryk på blyanten øverst til højre: **Ny besked**.",
  dmWeb2: "Skriv navnet på dem, du vil skrive med, i feltet **Til**. Du kan vælge flere.",
  dmApp2: "Vælg den første person, og tryk på **+** for at tilføje flere.",
  dmStep3: "Skriv din første besked, og send den. Så er samtalen startet.",
  dmInviteHeading: "Inviter nogen, der ikke er på Theta",
  dmWebInvite1:
    "Lad feltet **Til** være tomt. Giv samtalen et navn, og klik på **Opret og inviter**.",
  dmAppInvite1: "Tryk på **Ny gruppesamtale**, før du vælger nogen.",
  dmAppInvite2: "Giv samtalen et navn, og tryk på **Opret samtale**.",
  dmWebInvite2:
    "Kopiér linket, og send det, eller lad dem scanne QR-koden. Når de har oprettet sig på Theta, kommer de med i samtalen.",
  dmAppInvite3:
    "Tryk på **Del link**, eller lad dem scanne QR-koden. Når de har oprettet sig på Theta, kommer de med i samtalen.",

  // 6. Start gruppens chat
  chatTitle: "Sådan starter du en chat for gruppen",
  chatIntro: "Gruppechatten er en chat for gruppens medlemmer, som selv deltager, når de vil. Den ligger som fanen **Chat** i gruppen, lige efter Opslag. Kun en administrator af gruppen kan slå den til.",
  chatWeb1: "Gå til gruppen, og vælg fanen **Admin**.",
  chatApp1: "Gå til gruppen, og tryk på **Admin** ved siden af gruppens navn.",
  chatAppMenu: "Tryk på **Gruppechat**.",
  chatWeb2: "Vælg **Gruppechat** i menuen, og slå **Gruppechat** til.",
  chatApp2: "Tryk på **Slå gruppechat til**.",
  chatWeb3: "Klik på **Slå til**.",
  chatApp3: "Tryk på **Slå til**.",
  chatStep4:
    "Skal nye opslag og begivenheder også dukke op i chatten, slår du det til her. Fra start er det slået fra.",
  chatNote1:
    "Alle i gruppen kan dele et enkelt opslag i chatten med **Del i gruppechatten** i opslagets menu (⋮).",
  chatNote2:
    "Du kan også vælge gruppechat, når du opretter gruppen. Slår du chatten fra igen, bliver den slettet med alle beskeder.",

  // 7. Bliv verificeret
  verifyTitle: "Sådan bliver du verificeret",
  verifyIntro:
    "Når du er verificeret, ved vi, at du er et rigtigt menneske med én konto. Det tager under et minut med MitID. Vi får kun dit navn at vide, hvis du vælger at verificere med navn.",
  verifyWeb1: "Klik på dit billede øverst til højre, vælg **Indstillinger**, og vælg **Verificering** i menuen.",
  verifyApp1: "Tryk på **Profil** nederst, og tryk på **Indstillinger**.",
  verifyAppTab: "Vælg fanen **Verificering**. Den er den sidste, så du skal måske skubbe fanerne til siden for at se den.",
  verifyWeb2: "Vælg **Verificeret navn fra MitID** eller **Bekræftet uden navn**. Klik så på **Verificér med navn** eller **Bekræft uden navn**, og log ind med MitID, som du plejer.",
  verifyApp2: "Tryk på **Verificér med navn** eller **Verificér uden navn**, og log ind med MitID, som du plejer.",
  verifyStep3: "Når du kommer tilbage til Theta, er du verificeret.",
  verifyNote: "Har du ikke MitID? På siden **Verificering** kan du bede om at blive verificeret af Theta i et kort videomøde, hvor du viser dit pas eller kørekort.",
  verifyWhy: "Hvorfor skal man verificere sig, og hvad gør vi med dine oplysninger?",
  verifyBadges:
    "Når du er verificeret, står der **Bekræftet person** med et grønt flueben på din profil. Vælger du **Verificér med navn**, når du verificerer dig med MitID, eller trykker du senere på **Verificér dig med navn** på siden **Verificering**, vælger du selv, hvilke dele af dit navn der vises. Så står der et lille blåt flueben ved dit navn, som viser andre, at navnet er en del af dit rigtige, fulde navn. Er du verificeret af Theta, kan vi bekræfte dit navn ud fra din legitimation.",
};

const en: typeof da = {
  title: "User guide: Getting started",
  description:
    "Short guides with pictures: find groups, create a group, invite people, create an event, start a group message and a chat for the group, and get verified.",
  intro:
    "Seven short guides to what most people do first on Theta. Choose whether you use Theta on a computer or in the app, so the pictures match what you see. The pictures show Theta in Danish.",
  platformLabel: "Show the guide for",
  platformWeb: "On a computer",
  platformApp: "In the app",
  contents: "Contents",
  ringHint: "The ring in the pictures shows where to click or tap.",
  beforeTitle: "Before you start",
  beforeBody:
    "Anyone can find groups and read the open ones. To join, create, invite and write you need to be verified, so we know you are a real person. [How to get verified](#verificering)",
  toContents: "Back to contents",

  findTitle: "How to find groups",
  findIntro:
    "On Theta people meet in groups: an association, a block of flats, a gardening club. This is how you find the ones that suit you.",
  findWeb1: "Click **Explore groups** in the menu on the left.",
  findApp1: "Tap **Groups** at the bottom, then tap the compass at the top: **Explore groups**.",
  findStep2:
    "Type a name, a place or a topic in the search box. Choose **Map** if you would rather see the groups near you.",
  findWeb3: "Click a group to see it, and click **Join**. If the group is private, click **Request to join**, and the group's admins answer your request.",
  findApp3: "Tap a group to see it, and tap **Join**. If the group is private, tap **Request to join**, and the group's admins answer your request.",
  findNote: "Hidden groups can't be found. You can only get into them with an invitation.",

  createTitle: "How to create a group",
  createIntro:
    "It takes a few minutes. Choose **Step by step** and you are taken through it all, one question at a time.",
  createWeb1: "Click the **+** next to Groups in the menu on the left.",
  createWebExplore: "Or go to **Explore groups** and click **Create group**.",
  createApp1: "Tap **Groups** at the bottom, then tap **+** at the top.",
  createStep2:
    "Choose **Step by step**. If you already know what you want, choose **Quick setup**, which is one form.",
  createStep3: "Choose what kind of group it is, and give it a name and, if you like, a picture.",
  createStep4: "Choose who should be able to find and read the group: **Public**, **Private** or **Hidden**. Theta suggests a choice based on the kind of group.",
  createStep5: "Go through the remaining steps: where the group belongs, which features it should have (such as a group chat), and which rules apply. Finally you see it all together and create the group.",
  createStep6: "Afterwards Theta shows you how to invite people. See also [How to invite people](#inviter).",

  inviteTitle: "How to invite people to your group",
  inviteIntro: "The easiest way is to send the group's link to the people you want.",
  inviteWeb1: "Go to the group and click **Share**.",
  inviteApp1: "Go to the group and tap the share button beside the bell.",
  inviteWeb2: "Click **Copy link** and send the link by email, text message or wherever you talk to people. Or click **Send as a message** to send it to someone on Theta.",
  inviteApp2: "Tap **Copy link** and send the link by text message, email or another app. Or tap **Send as a message** to send it to someone on Theta.",
  inviteWeb3: "If you may invite, you can also click **Invite to the group** in the same menu and then **Create link**. With that link people join straight away, even in a private group. If they are next to you, click **QR code** and let them scan it.",
  inviteApp3: "If you may invite, you can also tap **Invite to the group** in the same menu, then **Create link** and then **Share link**. With that link people join straight away, even in a private group. If they are next to you, tap **QR code** and let them scan it.",
  inviteStep4: "Want to invite a particular person, even someone not on Theta yet? Admins can under **Admin** › **Invitations** › **Invite someone**.",
  inviteNote: "In private and hidden groups the admins decide who may invite. At first only the admins can. It can be changed under **Admin** › **Invitations**.",

  eventTitle: "How to create an event",
  eventIntro:
    "An event is something that happens at a set time: a work day, a meeting, a party. People can see it and say whether they are coming.",
  eventWeb1: "Click the **+** next to Events in the menu on the left.",
  eventWeb2: "Or go to **Explore events** and click **Create event**.",
  eventApp1: "Tap **Events** at the bottom, then tap **+** at the top.",
  eventWebGroup:
    "Or start in the group: choose the **Events** tab and click **Create**. The group is then already chosen.",
  eventAppGroup:
    "Or start in the group: choose the **Events** tab and tap **Create**. The group is then already chosen.",
  eventStepType:
    "Choose the **Event type**. A **Group event** belongs to one or more of your groups. A **Personal** event belongs to no group.",
  eventWebLast: "Type the name, time and place, and click **Create event**.",
  eventAppLast: "Type the name, time and place, and tap **Create** at the top.",
  eventNote:
    "You share a personal event with a link. Under **Who can find it?** you choose whether only people with the link can see it, or whether it is also shown on Theta.",

  dmTitle: "How to start a group message",
  dmIntro:
    "A group message is a conversation under **Messages** with the people you choose. It doesn't belong to a group, so only the people in the conversation can read it.",
  dmWeb1: "Go to **Messages** and click **New message**.",
  dmApp1: "Go to **Messages** and tap the pencil at the top right: **New message**.",
  dmWeb2: "Type the names of the people you want to write to in the **To** field. You can choose several.",
  dmApp2: "Choose the first person, then tap **+** to add more.",
  dmStep3: "Write your first message and send it. The conversation has started.",
  dmInviteHeading: "Invite someone who isn't on Theta",
  dmWebInvite1:
    "Leave the **To** field empty. Give the conversation a name and click **Create and invite**.",
  dmAppInvite1: "Tap **New group chat** before you choose anyone.",
  dmAppInvite2: "Give the conversation a name and tap **Create conversation**.",
  dmWebInvite2:
    "Copy the link and send it, or let them scan the QR code. Once they have signed up to Theta, they join the conversation.",
  dmAppInvite3:
    "Tap **Share link**, or let them scan the QR code. Once they have signed up to Theta, they join the conversation.",

  chatTitle: "How to start a chat for the group",
  chatIntro: "The group chat is a chat for the group's members, who join it themselves when they want to. It is the group's **Chat** tab, right after Posts. Only an admin of the group can turn it on.",
  chatWeb1: "Go to the group and choose the **Admin** tab.",
  chatApp1: "Go to the group and tap **Admin** next to the group's name.",
  chatAppMenu: "Tap **Group chat**.",
  chatWeb2: "Choose **Group chat** in the menu and turn **Group chat** on.",
  chatApp2: "Tap **Turn on the group chat**.",
  chatWeb3: "Click **Turn on**.",
  chatApp3: "Tap **Turn on**.",
  chatStep4:
    "If new posts and events should also show up in the chat, turn that on here. At first it is off.",
  chatNote1:
    "Anyone in the group can share a single post in the chat with **Share in the group chat** in the post's menu (⋮).",
  chatNote2:
    "You can also choose a group chat when you create the group. If you turn the chat off again, it is deleted with all its messages.",

  verifyTitle: "How to get verified",
  verifyIntro:
    "Once you are verified, we know you are a real person with one account. It takes less than a minute with MitID. We only learn your name if you choose to verify with name.",
  verifyWeb1: "Click your picture at the top right, choose **Settings**, and choose **Verification** in the menu.",
  verifyApp1: "Tap **Profile** at the bottom, then tap **Settings**.",
  verifyAppTab: "Choose the **Verification** tab. It is the last one, so you may need to swipe the tabs to see it.",
  verifyWeb2: "Choose **Confirmed name from MitID** or **Confirmed without name**. Then click **Verify with name** or **Confirm without name** and log in with MitID as usual.",
  verifyApp2: "Tap **Verify with name** or **Verify without name** and log in with MitID as usual.",
  verifyStep3: "When you come back to Theta, you are verified.",
  verifyNote: "No MitID? On the **Verification** page you can ask to be verified by Theta in a short video meeting, where you show your passport or driving licence.",
  verifyWhy: "Why verify, and what do we do with your information?",
  verifyBadges:
    "Once you are verified, your profile says **Confirmed person** with a green tick. If you choose **Verify with name** when you verify with MitID, or later press **Verify with your name** on the **Verification** page, you choose which parts of your name are shown. A small blue check then appears by your name, showing others that the name is part of your real, full name. If Theta verified you, we can confirm your name from your ID.",
};

// Unreviewed Greenlandic (2026-12-06, OSO-1719): drafted from the glossary's
// terms (eqimattaq/eqimattat, pisussaq, oqariartuut, qaaqqusissut,
// uppernarsaaneq, aqutsisoq, linki, Misissuigit, Pilersiguk), for the next
// oversaet round. Every key is in klPending, so Greenlandic readers see the
// Danish until the translator has approved it.
const kl: typeof da = {
  title: "Atuisunut ilitsersuut: Aallartinneq",
  description:
    "Ilitsersuutit naatsut assilissallit: eqimattanik nassaarneq, eqimattamik pilersitsineq, inunnik qaaqqusineq, pisussamik pilersitsineq, eqimattamut oqariartuummik eqimattamullu chat-imik aallartitsineq, uppernarsarnerlu.",
  intro:
    "Ilitsersuutit naatsut arfineq-marluk, Theta-mi siullermik iliuuserineqartartut pillugit. Theta qarasaasiakkut imaluunniit app-ikkut atorneraa toqqaruk, assiliartat takusatit naapertuussagaat.",
  platformLabel: "Ilitsersuut takutiguk",
  platformWeb: "Qarasaasiami",
  platformApp: "App-imi",
  contents: "Imai",
  ringHint: "Assini ammalortoq tooqqassallugu imaluunniit naqissallugu sumiissusia takutippaa.",
  beforeTitle: "Aallartinnginnerpit",
  beforeBody:
    "Kikkulluunniit eqimattanik nassaarsinnaapput ammasunilu atuarsinnaallutik. Ilaasortanngorniaruit, pilersitsiniaruit, qaaqqusiniaruit allanniaruilluunniit uppernarsagaasariaqarputit, inuunerit piviusoq ilisimaqqullugu. [Qanoq uppernarsarneqarsinnaavit](#verificering)",
  toContents: "Imainut",

  findTitle: "Eqimattanik qanoq nassaarsinnaavit",
  findIntro:
    "Theta-mi eqimattani naapittarpugut: peqatigiiffik, illorsuaq, naatsiivilerisut. Taamatut ilinnut naleqquttunik nassaarsinnaavutit.",
  findWeb1: "Saamerlermi menu-mi **Eqimattat misissukkit** tooruk.",
  findApp1: "Ammut **Eqimattat** tooruk, qulaanilu kompassi tooruk: **Eqimattat misissukkit**.",
  findStep2:
    "Ujarlerfimmi ateq, sumiiffik imaluunniit sammisaq allaguk. Eqimattat qanittut takujumagukkit **Nunap assinga** toqqaruk.",
  findWeb3: "Eqimattaq takujumallugu tooruk, **Ilaasortanngorit** tooruk. Eqimattaq matoqqappat **Ilanngunnissamut qinnuteqarit** tooruk, eqimattap aqutsisuisa noqqaassutit akissavaat.",
  findApp3: "Eqimattaq takujumallugu tooruk, **Ilaasortanngorit** tooruk. Eqimattaq matoqqappat **Ilanngunnissamut qinnuteqarit** tooruk, eqimattap aqutsisuisa noqqaassutit akissavaat.",
  findNote: "Eqimattat isertorsimasut nassaarineqarsinnaanngillat. Qaaqqusissummik taamaallaat iserfigineqarsinnaapput.",

  createTitle: "Eqimattamik qanoq pilersitsisinnaavit",
  createIntro:
    "Minutsialunnik atuisarpoq. **Alloriarnerit malillugit** toqqaruk, apeqqut ataaseq ataaseq ingerlatinneqassaatit.",
  createWeb1: "Saamerliup tungaani menumi Eqimattat saniani **+** tooruk.",
  createWebExplore: "Imaluunniit **Eqimattat misissukkit**-mut ikaarit, **Eqimattamik pilersitsigit** tooruk.",
  createApp1: "Ammut **Eqimattat** tooruk, qulaanilu **+** tooruk.",
  createStep2:
    "**Alloriarnerit malillugit** toqqaruk. Piumasat ilisimareersimagukkit **Sukkasuumik pilersitsineq** toqqarsinnaavat, immersugassaq ataasiinnaavoq.",
  createStep3: "Eqimattap suussusia toqqaruk, aqqissiullugulu assimillu ilaneqarsinnaalluni.",
  createStep4: "Eqimattaq kikkut nassaarisinnaaneraat atuarsinnaaneraallu toqqaruk: **Tamanut ammasoq**, **Matoqqasoq** imaluunniit **Isertorsimasoq**. Theta eqimattap suussusia naapertorlugu siunnersuuteqassaaq.",
  createStep5: "Alloriarfiit sinneri ingerlakkit: eqimattaq sumiinnersoq, suut atortussaanersut (soorlu eqimattap chat-ia), malittarisassallu. Naggataatigut tamaat takussavat eqimattarlu pilersissallugu.",
  createStep6: "Kingorna Theta-p inunnik qanoq qaaqqusisinnaanerit takutissavaa. Aamma takuuk [Inunnik qanoq qaaqqusisinnaavit](#inviter).",

  inviteTitle: "Eqimattannut inunnik qanoq qaaqqusisinnaavit",
  inviteIntro: "Det nemmeste er at sende gruppens link til dem, du gerne vil have med.",
  inviteWeb1: "Gå til gruppen, og klik på **Del**.",
  inviteApp1: "Gå til gruppen, og tryk på del-knappen ved siden af klokken.",
  inviteWeb2: "Klik på **Kopiér link**, og send linket i en mail, en sms eller hvor du ellers taler med folk. Eller klik på **Send som besked** for at sende det til nogen på Theta.",
  inviteApp2: "Tryk på **Kopiér link**, og send linket med sms, mail eller en anden app. Eller tryk på **Send som besked** for at sende det til nogen på Theta.",
  inviteWeb3: "Må du invitere, kan du også klikke på **Inviter til gruppen** i samme menu og derefter på **Opret link**. Med det link bliver folk medlem med det samme, også i en privat gruppe. Står de ved siden af dig, så klik på **QR-kode**, og lad dem scanne den.",
  inviteApp3: "Må du invitere, kan du også trykke på **Inviter til gruppen** i samme menu, derefter på **Opret link** og så på **Del link**. Med det link bliver folk medlem med det samme, også i en privat gruppe. Står de ved siden af dig, så tryk på **QR-kode**, og lad dem scanne den.",
  inviteStep4: "Vil du invitere en bestemt person, også en, der ikke er på Theta endnu? Det kan administratorerne under **Admin** › **Invitationer** › **Inviter en person**.",
  inviteNote: "Eqimattani matoqqasuni isertorsimasunilu aqutsisut kikkut qaaqqusisinnaanersut aalajangertarpaat. Aallaqqaammut aqutsisut kisimik. **Aqutsineq** › **Qaaqqusissutit** ataani allanngortinneqarsinnaavoq.",

  eventTitle: "Pisussamik qanoq pilersitsisinnaavit",
  eventIntro:
    "Pisussaq tassaavoq piffissami aalajangersimasumi pisussaq: suliffiusumik ulloq, ataatsimiinneq, nalliuttorsiorneq. Inuit takusinnaavaat peqataassanerlutillu akisinnaallutik.",
  eventWeb1: "Saamerliup tungaani menumi Pisussat saniani **+** tooruk.",
  eventWeb2: "Imaluunniit **Pisussat misissukkit**-mut ikaarit, **Pisussamik pilersitsigit** tooruk.",
  eventApp1: "Ammut **Pisussat** tooruk, qulaanilu **+** tooruk.",
  eventWebGroup:
    "Imaluunniit eqimattami aallartigit: **Pisussat** toqqaruk, **Pilersiguk** tooruk. Taava eqimattaq toqqareerneqarpoq.",
  eventAppGroup:
    "Imaluunniit eqimattami aallartigit: **Pisussat** toqqaruk, **Pilersiguk** tooruk. Taava eqimattaq toqqareerneqarpoq.",
  eventStepType:
    "**Begivenhedstype** toqqaruk. **Gruppebegivenhed** eqimattannut ataatsimut arlalinnulluunniit atavoq. **Personlig** pisussaq eqimattamut atanngilaq.",
  eventWebLast: "Aqqa, piffissaa sumiiffialu allakkit, **Pisussamik pilersitsigit** tooruk.",
  eventAppLast: "Aqqa, piffissaa sumiiffialu allakkit, qulaani **Pilersiguk** tooruk.",
  eventNote:
    "Pisussaq nammineq linkikkut siammarterpat. **Kikkut nassaarisinnaavaat?** ataani toqqassavat linkeqartut kisimik takusinnaassanersut imaluunniit Theta-mi aamma takutinneqassanersoq.",

  dmTitle: "Eqimattamut oqariartuummik qanoq aallartitsisinnaavit",
  dmIntro:
    "Eqimattamut oqariartuut tassaavoq **Oqariartuutit** ataani oqaloqatigiinneq inunnik nammineq toqqakkannik. Eqimattamut atanngilaq, oqaloqatigiinnermilu peqataasut kisimik atuarsinnaavaat.",
  dmWeb1: "**Oqariartuutit**-nut ikaarit, **Oqariartuut nutaaq** tooruk.",
  dmApp1: "**Oqariartuutit**-nut ikaarit, qulaani talerpiatungaani aqerluusaq tooruk: **Oqariartuut nutaaq**.",
  dmWeb2: "Allaffigerusutatit aqqi **Uunga** ataani allakkit. Arlallit toqqarsinnaavatit.",
  dmApp2: "Inuk siulleq toqqaruk, **+** tooruk allanik ilanniarlutit.",
  dmStep3: "Oqariartuut siulleq allaguk nassiullugulu. Taava oqaloqatigiinneq aallartippoq.",
  dmInviteHeading: "Theta-mi peqanngitsumik qaaqqusigit",
  dmWebInvite1:
    "**Uunga** imaqanngitsoq qimaguk. Oqaloqatigiinneq aqqissiuk, **Pilersiguk qaaqqusillutillu** tooruk.",
  dmAppInvite1: "Kimilluunniit toqqaanngikkallarlutit **Eqimattatut oqaloqatigiinneq nutaaq** tooruk.",
  dmAppInvite2: "Oqaloqatigiinneq aqqissiuk, **Oqaloqatigiinnermik pilersitsigit** tooruk.",
  dmWebInvite2:
    "Linki assiliguk nassiullugulu, imaluunniit QR-kodi scannerisitsiuk. Theta-mi nalunaarsoreerunik oqaloqatigiinnermut ilanngussapput.",
  dmAppInvite3:
    "**Linki siammaruk** tooruk, imaluunniit QR-kodi scannerisitsiuk. Theta-mi nalunaarsoreerunik oqaloqatigiinnermut ilanngussapput.",

  chatTitle: "Eqimattamut chat-imik qanoq aallartitsisinnaavit",
  chatIntro: "Eqimattap oqaloqatigiinnera eqimattap ilaasortaasa oqaloqatigiiffiat. Eqimattami ilivittut **Eqimattat oqaloqatigiinnerat**-iuvoq. Eqimattap aqutsisuata kisimi ikisinnaavaa.",
  chatWeb1: "Eqimattamut ikaarit, **Aqutsineq** toqqaruk.",
  chatApp1: "Eqimattamut ikaarit, eqimattap aqqata saniani **Aqutsineq** tooruk.",
  chatAppMenu: "**Eqimattami oqaloqatigiinneq** tooruk.",
  chatWeb2: "Menu-mi **Eqimattami oqaloqatigiinneq** toqqaruk, **Eqimattami oqaloqatigiinneq** ikkutiguk.",
  chatApp2: "**Eqimattami oqallinnermut pisiguk** tooruk.",
  chatWeb3: "**Ikiguk** tooruk.",
  chatApp3: "**Ikiguk** tooruk.",
  chatStep4:
    "Allagarsiussat pisussallu nutaat chat-imi aamma takkuttassappata, maani ikkutiguk. Aallaqqaammut ikkutinngilaq.",
  chatNote1:
    "Eqimattami kikkulluunniit allagarsiussaq ataaseq chat-imut siammartersinnaavaat allagarsiussap menu-ani (⋮) **Eqimattami oqaloqatigiinnermi siammaruk** atorlugu.",
  chatNote2:
    "Eqimattamik pilersitsigaangavit aamma eqimattap chat-ia toqqarsinnaavat. Chat-i qamikkuit peerneqassaaq oqariartuutini tamarmik ilanngullugit.",

  verifyTitle: "Qanoq uppernarsarneqarsinnaavit",
  verifyIntro:
    "Uppernarsagaagaangavit inuunerit piviusoq kontoqarlutillu ataatsimik ilisimavarput. MitID atorlugu minutsimit ataatsimit sivikinnerusumik atuisarpoq, kinaanerillu ilisimalissanngilarput.",
  verifyWeb1: "Qulaani talerpiatungaani assit tooruk, **Inissiiffiit** toqqaruk, menu-milu **Uppernarsaaneq** toqqaruk.",
  verifyApp1: "Ammut **Profili** tooruk, **Inissiiffiit** tooruk.",
  verifyAppTab: "**Uppernarsaaneq** toqqaruk. Kingulliuvoq, taamaattumik takujumallugu saneqqutsissagaluarpat.",
  verifyWeb2: "**Uppernarsaagit** tooruk, MitID-imillu iserit soorlu ileqqusarit.",
  verifyApp2: "**MitID atorlugu uppernarsaagit** tooruk, MitID-imillu iserit soorlu ileqqusarit.",
  verifyStep3: "Theta-mut uterukkit uppernarsagaalerputit.",
  verifyNote: "MitID-eqanngilatit? Quppernermi **Uppernarsaaneq** Theta-mit video-kkut ataatsimiinnermi naatsumi uppernarsarneqarnissat qinnutigisinnaavat, passit imaluunniit biilernermut allagartat takutillugu.",
  verifyWhy: "Sooq uppernarsaasoqartariaqarpa, paasissutissallu qanoq atortarpigit?",
  verifyBadges:
    "Når du er verificeret, står der **Bekræftet person** med et grønt flueben på din profil. Vælger du **Verificér med navn**, når du verificerer dig med MitID, eller trykker du senere på **Verificér dig med navn** på siden **Verificering**, vælger du selv, hvilke dele af dit navn der vises. Så står der et lille blåt flueben ved dit navn, som viser andre, at navnet er en del af dit rigtige, fulde navn. Er du verificeret af Theta, kan vi bekræfte dit navn ud fra din legitimation.",
};

export default defineMessages({
  da,
  en,
  kl,
  klPending: [
    "verifyBadges",
    "title", "description", "intro", "platformLabel", "platformWeb", "platformApp", "contents",
    "ringHint", "beforeTitle", "beforeBody", "toContents", "findTitle",
    "findIntro", "findWeb1", "findApp1", "findStep2", "findWeb3", "findApp3", "findNote",
    "createTitle", "createIntro", "createWeb1", "createWebExplore", "createApp1", "createStep2", "createStep3",
    "createStep4", "createStep5", "createStep6", "inviteTitle", "inviteIntro", "inviteWeb1",
    "inviteApp1", "inviteWeb2", "inviteApp2", "inviteWeb3", "inviteApp3", "inviteStep4",
    "inviteNote", "eventTitle", "eventIntro", "eventWeb1", "eventWeb2", "eventApp1",
    "eventWebGroup", "eventAppGroup", "eventStepType", "eventWebLast", "eventAppLast", "eventNote",
    "dmTitle", "dmIntro", "dmWeb1", "dmApp1", "dmWeb2", "dmApp2", "dmStep3", "dmInviteHeading",
    "dmWebInvite1", "dmAppInvite1", "dmAppInvite2", "dmWebInvite2", "dmAppInvite3", "chatTitle",
    "chatIntro", "chatWeb1", "chatApp1", "chatAppMenu", "chatWeb2", "chatApp2", "chatWeb3", "chatApp3",
    "chatStep4", "chatNote1", "chatNote2", "verifyTitle", "verifyIntro", "verifyWeb1", "verifyApp1", "verifyAppTab",
    "verifyWeb2", "verifyApp2", "verifyStep3", "verifyNote", "verifyWhy",
  ],
});
