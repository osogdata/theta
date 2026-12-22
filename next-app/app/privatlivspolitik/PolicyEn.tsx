import Link from "next/link";
import { cn } from "@/components/ui/cn";
import { ABOUT_COLUMN_CLASS } from "@/app/om/aboutColumn";
import { Item, Mail, Section } from "./parts";
import { StepBackChip } from "@/components/StepBackChip";
import { PAGE_TITLE } from "@/components/ui/PageHeader";

/**
 * THE PRIVACY POLICY IN ENGLISH, shown when Theta is in English: a
 * translation of the Danish text in page.tsx, sentence for sentence. Change
 * the Danish and change this with it. The Danish text is the one that applies,
 * which the first card says.
 */
export function PolicyEn({ updated }: { updated: string }) {
  const basis = "Legal basis";
  return (
    <div className="min-h-screen bg-ground">
      <article
        lang="en"
        className={cn(ABOUT_COLUMN_CLASS, "max-w-3xl space-y-4")}
      >
        <StepBackChip />
        <section className="bg-surface rounded-card border border-border p-6">
          <h1 className={`${PAGE_TITLE} native:sr-only`}>
            Privacy policy for Theta
          </h1>
          <p className="text-sm text-muted-foreground mt-2 native:mt-0">
            Last updated {updated}
          </p>
          <p className="mt-3 text-sm text-foreground leading-relaxed">
            This is a translation of the Danish privacy policy. If the two
            differ, the Danish version applies.
          </p>
          <h2 className="mt-5 text-lg font-bold text-foreground">
            Who is responsible
          </h2>
          <div className="mt-3 space-y-3 text-sm text-foreground leading-relaxed">
            <p>
              Theta is run by Os &amp; Data FMBA (CVR 45327809), Thoravej 29 2.,
              2400 København NV, Denmark, which is the data controller for your
              information. If you have questions, or want to use your rights,
              write to <Mail />.
            </p>
          </div>
        </section>

        <Section title="What we process, and why">
          <ul className="space-y-3">
            <Item
              basisLabel={basis}
              title="Your account"
              basis="contract (Art. 6(1)(b) GDPR)"
            >
              Name, email, password (stored as a hash we cannot read), profile
              and cover picture, description, and the area you live in, if you
              fill it in yourself. So you can log in and take part. We also
              store whether you have used your one free name change. When you
              change your name, we keep your previous name for 30 days, so you
              can undo the change from the email we send.
            </Item>
            <Item basisLabel={basis} title="What you share" basis="contract">
              Posts, comments, messages, reactions, polls, event sign-ups,
              pictures, videos and files, and your answers when you apply to
              join a group.
            </Item>
            <Item
              basisLabel={basis}
              title="MitID verification"
              basis="consent (point (a))"
            >
              You choose whether to verify yourself. When verification is
              required to take part on Theta, you must be verified to post,
              comment, react, join groups and send messages. You can always read
              along without it. We do not receive your CPR number. We store the
              id the MitID service gives you, a one-way code (hash) of it, so
              the same person cannot verify several accounts, and when you were
              verified. We read your date of birth from MitID to check that you
              are 18 or older, but we do not store it. A MitID belongs to the
              account it verified, so we also store which account the code
              belongs to. If your MitID needs to move to another account, write
              to support@theta.dk.
            </Item>
            <Item
              basisLabel={basis}
              title="Confirmed name"
              basis="consent (point (a))"
            >
              You choose whether to turn on Confirmed name. If you do, we store
              your full name as MitID gives it to us, or as a member of Theta&apos;s
              staff copies it from your passport or driving licence in the
              verification meeting. Your shown name is one of your first names
              and a later name. Everyone who is logged in sees a blue badge by
              your name. Only you and Theta&apos;s support see your full name. We store the name
              while Confirmed name is on. If you turn it off, support moves your
              MitID to another account, or a verification from Theta is
              withdrawn, we delete it at once.
            </Item>
            <Item
              basisLabel={basis}
              title="Verification without MitID (meeting with Theta)"
              basis="consent (point (a) and section 11 of the Danish Data Protection Act)"
            >
              If you do not have MitID, you can ask to be verified in a video
              meeting with us. We store your request and your reason. In the
              meeting you show a passport or driving licence with your photo and
              CPR number. We do not record the meeting and do not store a
              picture of your ID. We do not store your CPR number, only a
              one-way code (hash) of it, so the same CPR number cannot verify
              several accounts, and who verified you and when. We use the date
              of birth in your CPR number to check that you are 18 or older.
              You give your
              consent when you send the request, and can withdraw it by writing
              to <Mail />. We then remove the verification.
            </Item>
            <Item
              basisLabel={basis}
              title="Invitations"
              basis="legitimate interest (point (f))"
            >
              If a member invites you by email, we store your email address and
              who invited you, so the invitation works.
            </Item>
            <Item
              basisLabel={basis}
              title="Login and security"
              basis="legitimate interest"
            >
              IP address without its last part (e.g. 203.0.113.0) and browser
              and operating system (e.g. &quot;Firefox / Linux&quot;) for each
              login, and server logs with IP address. To protect your account
              and Theta and to find errors.
            </Item>
            <Item
              basisLabel={basis}
              title="Error reports"
              basis="legitimate interest"
            >
              If something goes wrong, a report is sent to our error tracking
              service with technical information about the error and your
              browser. The service is set up not to receive your IP address, and
              text and pictures on the screen are blurred.
            </Item>
            <Item
              basisLabel={basis}
              title="Emails and notifications"
              basis="contract"
            >
              We send emails about your account and, according to your settings,
              about activity in your groups with short excerpts. If you turn on
              push in your browser, the messages are sent encrypted through the
              browser&apos;s push service (e.g. Google or Apple), which cannot
              read them. If you use the Theta app, the notification&apos;s title
              and text are instead sent through Expo&apos;s push service, which
              can read them.
            </Item>
            <Item
              basisLabel={basis}
              title="Feedback"
              basis="legitimate interest"
            >
              What you send through the feedback button, voice messages and
              pictures included. Voice messages may be transcribed to text. We
              then send the audio to syv.ai, which turns it into text. Only
              voice messages in feedback are sent to syv.ai.
            </Item>
            <Item
              basisLabel={basis}
              title="Group bots"
              basis="legitimate interest"
            >
              In groups where the admin has turned on a bot, threads and
              messages the bot is to answer are sent to an AI service to write
              the answer. We keep a log of each conversation with the bot for 90
              days. Everyone who can read the bot&apos;s answer can see the log;
              a private conversation with the bot can only be seen by those in
              it.
            </Item>
          </ul>
        </Section>

        <Section title="Who can see what">
          <ul className="list-disc pl-5 space-y-1.5">
            <li>
              <strong>Public groups:</strong> posts and comments can be read by
              everyone, also without logging in, with the author&apos;s name and
              picture, and can be found by search engines.
            </li>
            <li>
              <strong>Private groups:</strong> only members see the posts and
              the member list. A post its author has made public can still be
              read by anyone with the link to that post. What describes the
              group can be seen by everyone, also without logging in: name,
              picture, location, number of members, which group it belongs to,
              what is under About, the questions for joining and some of the
              group&apos;s settings.
            </li>
            <li>
              <strong>Hidden groups:</strong> they are not shown in search,
              lists or suggestions. For anyone who has the group&apos;s link, a
              hidden group is otherwise like a private group.
            </li>
            <li>
              <strong>Theta&apos;s team in private and hidden groups:</strong>{" "}
              to handle a report, Theta&apos;s admins and moderators can open a
              private or hidden group and read it for up to 2 hours at a time,
              but not write in it. We record who opened the group, when and
              why. If Theta&apos;s team deletes a group, the group&apos;s admins
              and moderators are told, with the reason.
            </li>
            <li>
              <strong>Your profile and member lists:</strong> only for people
              logged in to Theta. Someone who is not a member of a group sees
              only the first 20 on its list and can search for a name. When
              you joined is seen only by the group&apos;s admins and
              moderators. So that nobody can collect member lists or names in
              bulk, we count how many members each account is shown today and
              how many people it finds by searching, and delete the counts
              again the next day.
            </li>
            <li>
              <strong>Messages:</strong> only those in the conversation.
              Messages, conversation names and the excerpts in notifications are
              encrypted in the database and in our backups with a key for each
              conversation. The keys are kept in a separate key system on our
              servers in Denmark, which logs every time a key is fetched. This
              applies fully from 13 November 2026, when the last backups from
              before the encryption have been deleted. Theta must still be able
              to read the messages to show them, send notifications (the first
              100 characters appear in emails and push messages) and, if you
              write to a bot, send the conversation to the bot.
            </li>
            <li>
              <strong>Reported content:</strong> if someone reports a post, a
              comment or a message, we keep a copy that the moderators and
              Theta&apos;s administrators can see, also if it is deleted
              afterwards. Content reported to Theta as illegal is kept for
              Theta&apos;s team, also if the account is deleted.
            </li>
            <li>
              <strong>Anonymous posts:</strong> your name is not shown, but
              Theta stores who wrote it, so we can deal with misuse.
            </li>
          </ul>
        </Section>

        <Section title="Sensitive information">
          <p>
            Theta does not ask for information about e.g. health or political or
            religious beliefs. If you share such things yourself, or your
            membership of a group reveals them, we process it only to show it to
            those you have chosen to share it with. The basis is your explicit
            consent (Art. 9(2)(a) GDPR), and you withdraw it by leaving the
            group or deleting the content.
          </p>
        </Section>

        <Section title="Who helps us (data processors)">
          <p>All except syv.ai are bound by a data processing agreement with us.</p>
          <ul className="list-disc pl-5 space-y-1.5">
            <li>
              <strong>Servers and database:</strong> DTU Computerome, in
              Denmark.
            </li>
            <li>
              <strong>Backup:</strong> Hetzner, in Germany. Our backups are
              encrypted before they are sent, so Hetzner cannot read them.
            </li>
            <li>
              <strong>Error reports:</strong> Sentry, in Germany.
            </li>
            <li>
              <strong>Email:</strong> Resend (USA). Emails are sent from
              Ireland, but details about them (recipient, subject, time and
              whether they were delivered) and Resend&apos;s logs are stored in
              the USA.
            </li>
            <li>
              <strong>MitID:</strong> Idura, in Denmark.
            </li>
            <li>
              <strong>Group bots:</strong> Berget AI, in Sweden.
            </li>
            <li>
              <strong>Push notifications in the Theta app:</strong> Expo (USA).
            </li>
            <li>
              <strong>Voice messages in feedback that are to be transcribed:</strong>{" "}
              syv.ai, in Denmark. They get only the audio of the voice message.
            </li>
            <li>
              <strong>Feedback we pass on to our development tool:</strong>{" "}
              Linear, in the EU.
            </li>
          </ul>
          <p>
            Some of them are American companies. Most keep our data in the EU;
            Expo processes push notifications in the USA, and Resend stores
            details about the emails we send in the USA. Transfers to the USA
            happen under the EU-US Data Privacy Framework or the EU&apos;s
            standard contractual clauses.
          </p>
        </Section>

        <Section title="Content from others">
          <p>
            <strong>YouTube videos only start when you click.</strong> Until
            then there is only a picture, which we fetch ourselves. If you press
            play, the video is fetched from YouTube (Google, USA), and they get
            your IP address and can store data in your browser.
          </p>
          <p>
            <strong>
              We fetch the pictures on link cards and in News for you.
            </strong>{" "}
            When a post shows a link with a picture, or News shows an article,
            the picture and the outlet&apos;s icon come from theta.dk. So the
            website being linked to does not get your IP address just because
            you scroll past. If you click the link, you are of course over with
            them.
          </p>
          <p>
            <strong>The group map</strong> still fetches the map tiles directly
            from OpenStreetMap (United Kingdom). They get your IP address.
          </p>
          <p>
            <strong>The address search on the map:</strong> if you look up an
            address when you put a pin on the map, our server looks it up with
            Klimadatastyrelsen (a Danish public authority). They get only the
            text you typed, not your IP address or who you are.
          </p>
        </Section>

        <Section title="How long we keep it">
          <ul className="list-disc pl-5 space-y-1.5">
            <li>
              <strong>Account, profile and content:</strong> until you delete
              it. You can delete your whole account yourself under{" "}
              <Link
                href="/indstillinger/konto"
                className="text-primary hover:underline"
              >
                Settings → Account
              </Link>
              . It happens at once: your profile disappears, your posts,
              comments and messages are replaced by &quot;deleted&quot;
              (others&apos; replies stay), and your documents and events are
              deleted completely.
            </li>
            <li>
              <strong>Posts, comments and messages you delete yourself:</strong>{" "}
              the text is removed at once. Pictures and files in them can then
              no longer be seen by others, and the files themselves are deleted
              30 days later. If you delete your whole account, your files are
              gone within a day. If a moderator removes your content, we keep it
              as documentation of the decision until you delete your account.
            </li>
            <li>
              <strong>Logs of conversations with group bots:</strong> 90 days,
              after which they are deleted automatically.
            </li>
            <li>
              <strong>Copies of reported content:</strong> 90 days after the
              report has been handled, and at the latest 90 days after the
              report if the case is never decided.
            </li>
            <li>
              <strong>Feedback:</strong> 180 days after we have handled it, with
              voice messages and pictures. Feedback we have not handled yet is
              kept until it is. If we have passed it on to Linear, it stays
              there until we close the case and delete it. If you delete your
              account, we delete your feedback on Theta at once, and its voice
              messages and pictures within a day.
            </li>
            <li>
              <strong>Confirmed name:</strong> while it is on.
            </li>
            <li>
              <strong>MitID information:</strong> as long as your account
              exists. We keep the code of every MitID your account has had, also
              if support has moved it to another account, or you have verified
              with another MitID. That way a suspension or deletion by Theta
              covers them too. If you delete your account, we keep the code for
              30 days, tied to no account, so it cannot be used on a new account
              straight away, and then we delete it.
            </li>
            <li>
              <strong>Suspension and deletion by Theta:</strong> if Theta
              suspends your account, we put the code of every MitID the account
              has had, and of your CPR number if Theta verified you, on a block
              list tied to no account. They then cannot be used to verify
              another account while the suspension lasts: 7 days, 30 days or
              until we lift it. If we lift it, or it ends, we delete the codes
              from the list within a day. If Theta deletes your account, the
              codes stay on the list for good, so you cannot verify a new
              account with the same MitID or CPR number. The code of a MitID is
              made from the id the MitID service gives us, not from your CPR
              number, so we cannot see from the code who you are. We can only
              recognise the same MitID if it is used again. Of a CPR number,
              too, the list holds only a code, not the number itself, and it is
              used only to recognise the same CPR number if it is used again.
            </li>
            <li>
              <strong>Verification without MitID:</strong> the request, until it
              has been handled. The code of your CPR number, and who verified
              you, until the verification is removed or you delete your account.
            </li>
            <li>
              <strong>Exclusions and blocks:</strong> if you are excluded from a
              group, or someone has blocked you, when you delete your account,
              we keep the code of your MitID (or of your CPR number, if Theta
              verified you) with that exclusion or block for as long as it
              lasts. If you come back with the same MitID, it applies again.
            </li>
            <li>
              <strong>Login sessions (IP and browser):</strong> 30 days after
              you log out or the session expires.
            </li>
            <li>
              <strong>Server logs:</strong> a short time; the limit is set by
              our operations setup.
            </li>
            <li>
              <strong>Error reports:</strong> 90 days.
            </li>
            <li>
              <strong>Backups:</strong> 30 days at Hetzner, after which
              deletions are also gone from the backup.
            </li>
          </ul>
        </Section>

        <Section title="Cookies">
          <p>
            Theta only uses cookies that are needed for Theta to work, or that
            remember a choice you have made yourself. No statistics,
            advertising or tracking.
          </p>
          <ul className="list-disc pl-5 space-y-1.5">
            <li>
              <code>_t</code>: keeps you logged in. It expires after a year, or
              when you log out.
            </li>
            <li>
              <code>theta_locale</code>: remembers the language you have
              chosen. It is kept for a year.
            </li>
            <li>
              <code>_session</code>, <code>_interaction</code> and{" "}
              <code>_interaction_resume</code>: used only when you log in to a
              connected app with Theta. <code>_session</code> remembers that you
              are logged in for 14 days. The other two keep track of the login
              itself for at most an hour. Each has a <code>.sig</code> cookie
              beside it, which shows that it has not been changed.
            </li>
          </ul>
          <p>
            Some things are stored only in your own browser, e.g. light or dark
            theme and drafts you have not sent.
          </p>
        </Section>

        <Section title="Your rights">
          <p>
            You have the right to access your information and receive a copy,
            have wrong information corrected, have it deleted, restrict or
            object to the processing, and withdraw a consent. Write to <Mail />,
            and we will answer within a month. You can delete your account
            yourself under Settings → Account, and download your data as a zip
            file under Settings → Privacy.
          </p>
          <p>
            If you want to complain, you can contact the Danish Data Protection
            Agency (Datatilsynet), Carl Jacobsens Vej 35, 2500 Valby,{" "}
            <a
              href="https://www.datatilsynet.dk"
              className="text-primary hover:underline"
            >
              datatilsynet.dk
            </a>
            .
          </p>
        </Section>

        <Section title="Changes">
          <p>
            If we change the policy significantly, we will say so on Theta. The
            date at the top shows the latest version. See also{" "}
            <Link href="/om" className="text-primary hover:underline">
              About Theta
            </Link>{" "}
            and our{" "}
            <Link
              href="/boernesikkerhed"
              className="text-primary hover:underline"
            >
              child safety standards
            </Link>
            .
          </p>
        </Section>
      </article>
    </div>
  );
}
