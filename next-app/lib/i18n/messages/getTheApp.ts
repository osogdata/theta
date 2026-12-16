import { defineMessages } from "../core";

/**
 * `/hent-appen` (OSO-1176) and the links to it from `GetTheApp`, `InstallPrompt`
 * and /om. A `…Steps` string is one step per line: the page splits it into a
 * numbered list, and `**…**` is what the member taps (`Emphasis`).
 */
export default defineMessages({
  da: {
    title: "Hent Theta",
    intro:
      "Theta findes som app til iPhone og Android og som web-app på din hjemmeskærm eller computer. Vælg det, der passer til dig.",
    otherWays: "Hent Theta-appen",
    appStoreTitle: "Fra App Store",
    appStoreFor: "Til iPhone og iPad. Appen opdaterer sig selv.",
    googlePlayTitle: "Fra Google Play",
    googlePlayFor:
      "Til Android. Den nemmeste vej, og appen opdaterer sig selv.",
    apkTitle: "Uden Google Play",
    apkFor:
      "Til Android-telefoner uden Google Play, fx med /e/OS eller GrapheneOS. Du henter appen direkte fra Theta.",
    apkButton: "Hent APK",
    apkSteps:
      "Tryk på **Hent APK**.\nÅbn filen, når den er hentet.\nSpørger telefonen, om browseren må installere apps, så tryk på **Indstillinger** og slå **Tillad fra denne kilde** til.\nGå tilbage, og tryk på **Installer**.",
    apkHasPlay:
      "Har du allerede Theta fra Google Play, skal du afinstallere den først.",
    apkPush:
      "Uden Google Play-tjenester kan appen ikke sende notifikationer til telefonen. Du får dem stadig på e-mail.",
    apkUpdates:
      "Små opdateringer kommer af sig selv. Når der kommer en ny version af appen, henter du den her igen.",
    webAppTitle: "Som web-app",
    webAppFor:
      "På iPhone, Android og computer. Der er intet at installere: Theta åbner i sit eget vindue og er altid den nyeste version.",
    webAppIphone: "iPhone og iPad",
    webAppIphoneSteps:
      "Åbn Theta i Safari.\nTryk på **Del** (firkanten med en pil).\nVælg **Føj til hjemmeskærm**, og tryk på **Tilføj**.",
    webAppAndroid: "Android",
    webAppAndroidSteps:
      "Åbn Theta i Chrome.\nTryk på **⋮** øverst til højre.\nTryk på **Installer app** eller **Føj til startskærm**.",
    webAppComputer: "Computer",
    webAppComputerSteps:
      "I Chrome eller Edge: klik på installer-ikonet i højre side af adressefeltet, eller vælg **Installer Theta** i browserens menu.\nI Safari på Mac: vælg **Arkiv** og så **Føj til Dock**.",
    moreWays: "Andre måder at hente Theta",
    aboutBody:
      "Hent appen fra App Store eller Google Play, hent den uden Google Play, eller brug Theta som web-app.",
  },
  en: {
    title: "Get Theta",
    intro:
      "Theta is an app for iPhone and Android, and a web app on your home screen or computer. Pick what suits you.",
    otherWays: "Download the Theta app",
    appStoreTitle: "From the App Store",
    appStoreFor: "For iPhone and iPad. The app updates itself.",
    googlePlayTitle: "From Google Play",
    googlePlayFor: "For Android. The easiest way, and the app updates itself.",
    apkTitle: "Without Google Play",
    apkFor:
      "For Android phones without Google Play, such as /e/OS or GrapheneOS. You download the app straight from Theta.",
    apkButton: "Download APK",
    apkSteps:
      "Tap **Download APK**.\nOpen the file once it has downloaded.\nIf the phone asks whether the browser may install apps, tap **Settings** and turn on **Allow from this source**.\nGo back and tap **Install**.",
    apkHasPlay:
      "If you already have Theta from Google Play, uninstall it first.",
    apkPush:
      "Without Google Play services the app cannot send notifications to the phone. You still get them by email.",
    apkUpdates:
      "Small updates arrive by themselves. When a new version of the app comes out, download it here again.",
    webAppTitle: "As a web app",
    webAppFor:
      "On iPhone, Android and computer. There is nothing to install: Theta opens in its own window and is always the latest version.",
    webAppIphone: "iPhone and iPad",
    webAppIphoneSteps:
      "Open Theta in Safari.\nTap **Share** (the square with an arrow).\nChoose **Add to Home Screen**, then tap **Add**.",
    webAppAndroid: "Android",
    webAppAndroidSteps:
      "Open Theta in Chrome.\nTap **⋮** in the top right corner.\nTap **Install app** or **Add to Home screen**.",
    webAppComputer: "Computer",
    webAppComputerSteps:
      "In Chrome or Edge: click the install icon on the right of the address bar, or choose **Install Theta** in the browser's menu.\nIn Safari on a Mac: choose **File**, then **Add to Dock**.",
    moreWays: "Other ways to get Theta",
    aboutBody:
      "Get the app from the App Store or Google Play, download it without Google Play, or use Theta as a web app.",
  },
  kl: {
    title: "Theta aajuk",
    intro:
      "Theta iPhone-imut Android-imullu app-itut pissarsiassaavoq, web-app-itullu oqarasuaatip saqqaani PC-imiluunniit atorneqarsinnaalluni. Ilinnut naleqquttoq toqqaruk.",
    otherWays: "Periaatsit allat",
    appStoreTitle: "App Store-mit",
    appStoreFor: "iPhone-imut iPad-imullu. App imminut nutartertarpoq.",
    googlePlayTitle: "Google Play-mit",
    googlePlayFor:
      "Android-imut. Periaaseq oqinnerpaaq, app-ilu imminut nutartertarpoq.",
    apkTitle: "Google Play atornagu",
    apkFor:
      "Android-oqarasuaatinut Google Play-mik atuisinnaanngitsunut, soorlu /e/OS-imik GrapheneOS-imilluunniit atuisunut. App Theta-mit toqqaannartumik aassavat.",
    apkButton: "APK aajuk",
    apkSteps:
      "**APK aajuk** tooruk.\nFili aaneqareerpat ammaruk.\nOqarasuaatip aperippatit browseri app-inik ikkussuisinnaatitaanersoq, **Indstillinger** tooruk, taava **Tillad fra denne kilde** ikiguk.\nUterit, taava **Installer** tooruk.",
    apkHasPlay:
      "Theta Google Play-mit pigereerukku, siullermik peertariaqarpat.",
    apkPush:
      "Google Play-p kiffartuussineri peqanngippata, app oqarasuaammut nalunaarutinik nassiussisinnaanngilaq. E-mailikkut suli pissavatit.",
    apkUpdates:
      "Nutarterinerit mikisut nammineerlutik pisarput. App nutaaq saqqummeraangat, maani aateqqissavat.",
    webAppTitle: "Web-app-itut",
    webAppFor:
      "iPhone-imi, Android-imi PC-imilu. Ikkussugassaqanngilaq: Theta nammineq igalaasamini ammartarpoq, tamatigullu nutaanerpaajuvoq.",
    webAppIphone: "iPhone aamma iPad",
    webAppIphoneSteps:
      "Theta Safari-mi ammaruk.\n**Del** tooruk (sisamanik saneralik qarsuusalik).\n**Føj til hjemmeskærm** toqqaruk, taava **Tilføj** tooruk.",
    webAppAndroid: "Android",
    webAppAndroidSteps:
      "Theta Chrome-mi ammaruk.\n**⋮** qulaani talerpiatungaaniittoq tooruk.\n**Installer app** imaluunniit **Føj til startskærm** tooruk.",
    webAppComputer: "PC",
    webAppComputerSteps:
      "Chrome-mi Edge-imiluunniit: adressimut immersugassap talerpiatungaani ikkussuinermut ikoni tooruk, imaluunniit browserip menuani **Installer Theta** toqqaruk.\nMac-imi Safari-mi: **Arkiv** toqqaruk, taava **Føj til Dock** toqqaruk.",
    moreWays: "Theta-mik pissarsinissamut periaatsit allat",
    aboutBody:
      "App Store-mit Google Play-milluunniit app aajuk, Google Play atornagu aajuk, imaluunniit Theta web-app-itut atoruk.",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "aboutBody",
    "apkButton",
    "apkFor",
    "apkHasPlay",
    "apkPush",
    "apkSteps",
    "apkTitle",
    "apkUpdates",
    "appStoreFor",
    "appStoreTitle",
    "googlePlayFor",
    "googlePlayTitle",
    "intro",
    "moreWays",
    "otherWays",
    "title",
    "webAppAndroid",
    "webAppAndroidSteps",
    "webAppComputer",
    "webAppComputerSteps",
    "webAppFor",
    "webAppIphone",
    "webAppIphoneSteps",
    "webAppTitle",
  ],
});
