import { Link } from "react-router-dom";
import type { LegalDocument } from "./document";

/**
 * Source of truth for the Privacy Policy. `privacy.pt-BR.tsx` translates it.
 */
export const privacyEn: LegalDocument = {
  locale: "en",
  path: "/privacy",
  title: "Privacy Policy · pqp",
  description:
    "How pqp.gg handles personal data: what we collect, our legal bases, where it is processed, retention, and your rights under the LGPD and UK data protection law.",
  heading: "Privacy Policy",
  updated: "28 December 2026",
  sections: [
    {
      id: "intro",
      body: (
        <>
          <p>
            This policy explains what personal data <strong>pqp.gg</strong>{" "}
            collects, why, and what you can do about it. We have tried to
            describe the product as it actually works today, including the parts
            that are not finished — where a control does not exist yet, we say
            so instead of describing one we have not built.
          </p>
          <p>
            If you self-host pqp, you are the controller for your own instance.
            This document still describes what the software stores, so you can
            write your own policy from it.
          </p>
        </>
      ),
    },
    {
      id: "controller",
      heading: "Who is responsible for your data",
      body: (
        <p>
          <strong>The operator of pqp.gg</strong> is the controller: one person
          in the United Kingdom, running it as a personal project rather than a
          company. There is no privacy team and no appointed data protection
          officer — appointing one would be theatre for a project this size. The
          same person who wrote the code answers the data-protection questions,
          and there is one address for it: <strong>contato@pqp.gg</strong>.
          Wherever this policy says to write to us, that is the address and that
          is who reads it.
        </p>
      ),
    },
    {
      id: "which-law",
      heading: "Which law applies",
      body: (
        <>
          <p>
            This policy is written against the{" "}
            <strong>
              Lei Geral de Proteção de Dados (Lei nº 13.709/2018, LGPD)
            </strong>
            , because that is the law most of the people using pqp.gg are
            covered by. Because the operator is in the United Kingdom,{" "}
            <strong>
              UK data protection law — the UK GDPR and the Data Protection Act
              2018 — also applies
            </strong>
            .
          </p>
          <p>
            We are not going to maintain two lists that say almost the same
            thing. The rights described below are honoured for <em>everyone</em>
            , whichever of the two laws happens to grant them to you, and where
            one gives you something the other does not, you get it.
          </p>
        </>
      ),
    },
    {
      id: "age",
      heading: "Age",
      body: (
        <>
          <p>
            pqp.gg is for people <strong>18 and over</strong>. We do not
            knowingly process the personal data of children or adolescents. If
            you believe a minor is using pqp.gg, tell us at{" "}
            <strong>contato@pqp.gg</strong> and we will terminate the account
            and delete the data. See the <Link to="/terms">Terms of Service</Link>{" "}
            for the eligibility rule.
          </p>
          <p>
            <strong>How we ask, and what we keep.</strong> The first time you
            use the app after signing in, we ask for your{" "}
            <strong>date of birth</strong> — day, month and year — and you can
            answer only once. The server works out whether you are 18 yet.{" "}
            <strong>If you are, we do not keep the date</strong>: your account
            keeps the yes-or-no answer and the moment you gave it, and the date
            itself is never written to our database. If the answer is that you
            are under 18, the account is blocked from using pqp.gg and we do
            keep the date you entered, because it is the record an appeal would
            have to be decided on. Both the answer and the date, where there is
            one, live on your account, so deleting your account deletes them.
          </p>
          <p>
            This is a <strong>self-declaration that we enforce</strong>, not age
            verification. We do not ask for a document and we do not use an
            age-assurance provider, because that would mean holding far more
            personal data about you than an 18+ rule needs. An account blocked
            by this check can still download its data and delete itself: your
            rights do not depend on being welcome.
          </p>
        </>
      ),
    },
    {
      id: "what-we-collect",
      heading: "What we collect",
      body: (
        <>
          <p>
            <strong>Account and profile.</strong> Sign-in is handled by{" "}
            <a href="https://clerk.com" target="_blank" rel="noreferrer">
              Clerk
            </a>
            , a third-party identity provider.{" "}
            <strong>
              Clerk holds your email address and login credentials. We do not
              copy it into our own database
            </strong>{" "}
            — though nothing stops you typing it into a field yourself, such as
            your display name or a message, and if you do, it is stored like any
            other text you write. What we store on our side is: a Clerk user
            identifier, your display name, your <code>name#1234</code> tag,
            an optional public <code>@handle</code> if you claimed one, an
            avatar URL, an optional profile banner, the <em>domains</em> of
            your verified email addresses
            (for example <code>empresa.com.br</code>, used for company-domain
            server joins — never the mailbox itself), your DM privacy setting,
            and when the account was created. If the link that first brought
            you to pqp.gg carried campaign parameters (
            <code>utm_source</code>, <code>utm_medium</code>,{" "}
            <code>utm_campaign</code>, <code>gclid</code> or <code>ref</code>
            ), those values and the page
            you landed on are saved on the account once, at sign-up, and never
            changed afterwards, so we can tell which links bring people here.
            This uses no cookie and no third party (see the{" "}
            <Link to="/cookies">Cookie notice</Link>), and it is only ever
            read as a count per campaign, never as a list of people.
          </p>
          <p>
            <strong>Content you post.</strong> Message text, timestamps, edits,
            pins, replies, @-mentions, and emoji reactions. Messages are stored
            so history works when you reload, and so other members of a channel
            can read them. We also keep a per-channel &quot;last read&quot;
            marker so unread badges work.
          </p>
          <p>
            <strong>Communities.</strong> Servers you create or join, channel
            names and topics, your role (owner / admin / member), invite codes
            you create, and bans — including the free-text reason a moderator
            typed.
          </p>
          <p>
            <strong>Public profile.</strong> If you claim a unique{" "}
            <code>@handle</code>, we publish a thin page at{" "}
            <code>pqp.gg/@that-handle</code> that anyone on the internet can open
            without signing in: display name, avatar, optional banner, join
            month (not the day), public-community badges, approved depoimentos,
            and any game connection you marked public. It does not include
            your id, your <code>name#1234</code> tag, your email, or whether
            you are online. A listed community can have a similar poster at{" "}
            <code>pqp.gg/c/slug</code>: name, tagline, pictures, member count,
            never a member list. Unfurlers (WhatsApp, Twitter, and the rest)
            get Open Graph tags injected at the edge so the card is not a
            blank SPA.
          </p>
          <p>
            <strong>Game connections.</strong> Steam, Battle.net, and Twitch
            are optional. Connecting one is not a second login. We store the
            provider, that provider&apos;s user id, the display name and
            picture they gave us, an optional profile URL, the visibility you
            chose, and when you connected. Access tokens are used once to learn
            who you are, then discarded. The default visibility is people who
            already share a server or a friendship with you.{" "}
            <strong>Public</strong> also puts it on the public page, including a
            Steam profile URL if you opt in. Disconnecting deletes the row.
          </p>
          <p>
            <strong>Depoimentos.</strong> A friend can write a short note for
            your profile. It is not public until you approve it. The public page
            shows the newest six approved notes as a name, a picture, and
            (only if they claimed one) their handle — not their id or tag.
            Deleting your account removes notes you wrote from other people&apos;s
            pages, and removes the notes on yours.
          </p>
          <p>
            <strong>Files and images.</strong> When file attachments are
            enabled, we store the filename, type, size, and dimensions in our
            database, and the file itself in S3-compatible object storage.
            Attachments are <strong>enabled</strong> on pqp.gg today. A profile
            banner uses the same storage. GIFs picked from the GIF search are
            stored as a link to the GIF provider, not as a copy. A freshly uploaded
            image sent in a channel or posted to a community&apos;s Baú is
            checked by an automated image-safety service before it is visible
            to anyone else (image scanning is on at pqp.gg today). A match can
            drop the file without a person reading it. That is a check of the
            file, not a decision about you as a person. Video, audio and PDF files, avatars and banners are not scanned today. The exception is frames from videos published in public Jam songs: see &quot;Jam&quot;.
          </p>
          <p>
            <strong>Watch parties.</strong> A watch party is a broadcast, and we
            record it. The recording holds what the audience receives: the
            shared screen and its sound, the host&apos;s camera if it is on, and
            the voices of the host and of any guests the host puts on air, while
            they are on air. It does not hold the audience, or the voices of other people
            in the room who are not on air. We can also turn on a setting that
            saves the host&apos;s microphone as a separate audio file beside the
            broadcast. With each recording we store the channel and when it started and
            ended. For some broadcasts we also store which account was
            presenting. That record stays after the files are deleted. While a broadcast is live we also note which
            accounts are watching, so the audience can be counted, and delete
            each entry about a day after that person was last seen watching.
            The files are stored
            in Cloudflare R2, in its Eastern North America location. Who can see
            them, and for how long, is under &quot;Voice calls&quot; and
            &quot;How long we keep things&quot;.
          </p>
          <p>
            <strong>Watch party waitlist.</strong> If you sign up for the watch
            party waitlist, we store your answer: the server it is for (if
            any), whether you asked as someone who runs that server or as a
            viewer, the audience size you picked, an optional short note, an
            optional Twitch or Kick name, and whether it was approved.
          </p>
          <p>
            <strong>Your country.</strong> pqp.gg runs voice servers in more
            than one region. So when the app connects to our server, we store on
            your account the two-letter code of the country the connection comes
            from (for example <code>BR</code>) and when we saw it. The code
            comes from Cloudflare, which the connection passes through on its
            way to us. We never store your IP address or your
            city for this. It is used only to choose where a server&apos;s voice
            calls run: see &quot;Voice calls&quot;.
          </p>
          <p>
            <strong>Which app you use.</strong> When the app connects, we read
            your browser&apos;s user agent and keep only a short summary on your
            account: whether you are on the web, the desktop app, the iPhone app
            or the Android app, the version of our app when it tells us, your
            operating system family (for example Windows or macOS) and your
            browser family (for example Chrome or Firefox), and when we last
            saw it. We do not keep the user agent itself, your IP address, your
            device model or version numbers of your browser or system. Only
            this instance&apos;s operators can read it, to work out why a call
            or a screen share is not working for you. It is not shown to other
            members or on your profile. We delete it 90 days after we last saw
            that app, and when you delete your account.
          </p>
          <p>
            <strong>Push notifications.</strong> If you turn on push
            notifications, we store what your browser or phone gives us to reach
            it: a web push address and its public keys, or an Apple or Google
            device token. We delete it when the push service tells us it no
            longer works, and when you delete your account. A push can name the
            server, the channel, the person who wrote or who is calling, or the
            title of an event. It never contains the text of a message.
          </p>
          <p>
            <strong>Settings.</strong> Notification preferences, theme,
            mute-on-join and audio volumes are saved to your account so they
            follow you between devices, and mirrored in your browser&apos;s
            local storage. See the <Link to="/cookies">Cookie notice</Link>.
            Your language choice is saved to your account too, but only to pick
            the language of push notifications. Those exist in English and
            Portuguese, so a Spanish choice is saved as English. It does not
            change the language on your other devices.
          </p>
          <p>
            <strong>Moderation records.</strong> Server owners and admins get an
            audit log of administrative actions in their server — who kicked,
            banned, changed a role, deleted someone else&apos;s message, renamed
            a channel, or exported the server. It records the actor, the action,
            the target id, an optional reason, and the previous value of
            whatever changed. It does not record message text, with one
            exception: when AutoMod blocks a message, the entry records the
            channel, the rule, and the word, link or fragment that matched. It
            does not hold the rest of the message.
          </p>
          <p>
            <strong>AutoMod alerts.</strong> If a server&apos;s staff turned on
            AutoMod and chose an alert channel, then when AutoMod blocks a
            message it posts a card in that channel, at most one card for the
            same member in that server every 10 seconds. A message blocked
            inside that window gets no card of its own. The card shows the rule,
            the member&apos;s name and tag, the channel, the matched fragment,
            and the text of the blocked message (up to its first 1,024
            characters). The blocked message itself is not posted where it was
            sent. The card is stored as an ordinary message in the alert
            channel. Everyone who can read that channel can read it, and that
            server&apos;s message retention window applies to it. AutoMod is
            its author, so deleting your account does not remove it. The
            audit log entry is written for every blocked message, including the
            ones that get no card.
          </p>
          <p>
            <strong>Link previews.</strong> When you post a link, our server
            fetches that page once to read its preview tags and caches the
            title, description, site name and preview image against the URL.
            That cache is keyed by the URL only — it does not record who posted
            it.
          </p>
          <p>
            <strong>Feedback and call ratings.</strong> If you send feedback
            from Settings, we store the text, your account, your browser&apos;s
            user agent, and where you were when you wrote it: the platform, the
            app version, the page in the app, your language, the window size,
            whether you were in a call and how it was connected, and the
            error-report session id described under &quot;Error
            reporting&quot;. If you rate a call, we store the score, an optional
            note, the channel, how long the call lasted, how many people were
            in it, which path it took, and whether someone shared a screen.
          </p>
          <p>
            <strong>Activity and first steps.</strong> We keep two small
            records for each account, for our own counts. The first is the days
            your account was active: one row for each day, in São Paulo time,
            on which the app connected to our server or you did something in
            it, such as sending a message, reacting, or joining a call or a
            watch party. It holds the day only, not what you did or for how
            long. The second is the time of your first steps: when the account
            was created, and the first time you passed the age check, claimed a
            handle, joined a server, sent a message, joined a voice room or
            hosted a watch party. The operator uses them to count daily,
            weekly and monthly active accounts, whether people who sign up come
            back, and how far new accounts get. The reports the operator reads
            hold counts, not names. Both records are deleted with your account. The data export includes the days,
            but not the first steps yet.
          </p>
          <p>
            <strong>Year in review.</strong> For each account and each day, in
            São Paulo time, we also count how long you spent in calls with at
            least one other person, how much of that time your microphone was
            open, how long you shared your screen, how much of that was with
            your microphone closed, and how many tracks you added to a
            call&apos;s music queue. We also keep a list of the watch parties
            you watched. We do not record who was in a call with you, or
            anything that was said.
          </p>
          <p>
            Your year in review is put together when you open it. It uses these
            counts, the days your account was active, and what your account
            already holds: the messages you wrote, how many messages you and
            each person you talk to one to one sent each other, your reactions,
            your servers, and the watch parties you hosted. To pick its genre,
            it compares your call time and the tracks you queued with the level
            that one account in ten reaches, a number that names nobody. The
            first time you open it after the year is over, we save the result:
            numbers, the reaction you used most, and the internal ids of the
            people, servers, channels and watch parties in it, never a name or
            the text of a message. Only you can open it. The microphone counts
            are not shown in it. We use those to understand how calls are used.
          </p>
          <p>
            You can turn this off in Settings, under Privacy. That deletes the
            saved result and stops these counts and the list of watch parties.
            The days your account was active are still recorded, for the counts
            described above. What was already counted stays until you delete
            your account, in case you turn it back on. The data export includes
            all of it.
          </p>
          <p>
            <strong>Technical.</strong> Application logs of errors and
            connection events. Most log lines record a connection number and a
            user id, not your IP address. A few record more: when you sign in to
            the desktop app through your browser, that log line holds your IP
            address and your browser&apos;s user agent. The logs of our API
            server are sent to Grafana Cloud, run by Grafana Labs, and kept
            there for 14 days. The API server also keeps its own copy of its
            recent logs, up to 100 MB per service, which at our volume covers
            several months. Your IP address is also read in memory to enforce
            rate limits. It is not written to our database as it is. The one trace is the play count on jam.pqp.gg, which keeps a keyed hash for a few hours: see &quot;Jam&quot;.
          </p>

          <h3>Site analytics</h3>
          <p>
            The marketing pages and the app use{" "}
            <strong>Cloudflare Web Analytics</strong> so we can tell whether
            anyone is arriving and whether the site is fast enough to use. It is
            cookieless: it stores nothing on your device and uses no persistent
            identifier, so it cannot recognise you on a later visit or follow
            you to another site.
          </p>
          <p>
            What it records is the page address, the page that referred you,
            your country, your browser and device type, and how quickly pages
            loaded. That is aggregate traffic measurement, not a profile — there
            is no way for us to look up an individual person in it, and it is
            never joined to your account.
          </p>
          <p>
            The script is injected by Cloudflare at the edge rather than bundled
            into the app, so you will not find it in our source code. Blocking
            it with a browser extension breaks nothing.
          </p>
          <p>
            The same pages also load <strong>Umami</strong>, run by its makers
            as Umami Cloud, for the same purpose: counting visits and seeing
            which pages people arrive on. It is cookieless too, stores nothing
            on your device, and uses no persistent identifier. It records the
            page address, the referring page, and your country, browser and
            device type, all of it aggregate. It also counts a few named steps, such as tapping a sign-up
            button on a marketing page or, inside the app, passing the age
            check or creating a server, as a name and a few labels (such as how long a
            step took), never an id. It never
            sees your account, and blocking it also breaks nothing. Which
            region Umami Cloud stores the data in depends on how its account is
            set up, and this policy does not promise one.
          </p>
          <p>
            Two of them, because they answer slightly different questions and
            neither costs you anything to be measured by. If that changes, this
            paragraph changes with it.
          </p>

          <h3>Error reporting</h3>
          <p>
            The web app on pqp.gg uses <strong>Grafana Faro</strong>, run by
            Grafana Labs, to tell us when something breaks so we can fix it. It
            sends reports to Grafana&apos;s collector in São Paulo. A report
            holds the page address, the error message and where in our code it
            happened, messages the app writes to the browser console at the
            info, warning and error levels, reports of anything the browser
            blocked under the site&apos;s security policy, page speed
            measurements, the addresses and
            timings of requests the app makes, and your browser and operating
            system.
          </p>
          <p>
            It carries a random session id, kept in your browser&apos;s session
            storage and replaced after 15 minutes idle or four hours. Our code never tells it who you are: no name, no email, no account id.
            If you send feedback from the app, the feedback carries that
            session id, so we can find the reports from around that moment. But
            the addresses of the requests the app makes are reported in full,
            query string included, and some contain ids. The link the app uses
            to fetch a watch-party stream carries a token that contains your
            account id. So a report about those requests can identify your
            account to Grafana, even though our code never tells Faro who you
            are. Grafana also receives the IP address of each report, as any
            server does, and may derive an approximate location from it.
            Whether it does is a setting on Grafana&apos;s side. Faro
            sets no cookie, and it does not record clicks, keystrokes or the
            screen. It starts only when the build is given our
            collector address, and only the hosted pqp.gg build is, so a
            self-hosted copy reports nothing to us.
          </p>

          <h3>Advertising measurement</h3>
          <p>
            pqp.gg buys a small amount of advertising, and it carries{" "}
            <strong>the Google Ads tag</strong> so we can tell whether an ad
            produced an account and not just a click. Apart from the sign-in
            cookies Clerk needs to keep you logged in, this is the one thing on
            the site that is not cookieless, and we would rather say so plainly
            than bury it. Google&apos;s tag loads on every page of pqp.gg. It
            gives every visitor a first-party cookie on the pqp.gg domain,{" "}
            <code>_gcl_au</code>, holding a random identifier, and when your
            visit came from an ad it records that in other cookies whose names
            begin <code>_gcl_</code>.
          </p>
          <p>
            Each time you load a page, the tag reports the page view to Google:
            the page address and title, your screen size, your browser and
            operating system, and the identifier in its <code>_gcl_au</code>{" "}
            cookie. Google also sees your IP address, which is what any
            third-party script sees. Some of these reports go to the addresses
            Google Ads uses to build remarketing audiences. Our code sets the
            tag up in the ordinary way and does not turn off ad
            personalisation, so Google can add your visit to an audience list
            for our ad account, and our ads can be shown to you again.
          </p>
          <p>
            When an account is created, our code sends the tag one more
            event: that a sign-up happened. It is addressed to our ad account
            and carries nothing else, so it has no name, email or user id.
            Those are the only two things our code sends: one page view for
            each page load, and this one sign-up event. If you arrived from an
            ad, we also store the <code>gclid</code> on the account once, with
            the other campaign parameters. Our code does not use enhanced
            conversions, the Google Ads feature that sends a hashed email
            address with a conversion, and sends no email address. The tag is
            Google&apos;s own script, so what Google does with what it
            receives, under the settings of our ad account, is for Google to
            describe.
          </p>
          <p>
            Google is a third party here and handles what it receives, including
            your IP address, under its own terms. Blocking the tag with a
            browser extension, or blocking its <code>_gcl_</code> cookies,
            breaks nothing: the product works exactly the same and the sign-up
            simply goes uncounted. You can also switch off ad personalisation
            in your Google account&apos;s ad settings, at{" "}
            <code>adssettings.google.com</code>.
          </p>
          <p>
            This is true of the hosted pqp.gg and of nothing else. The tag is
            added at build time, and only when the build is given our
            advertising account id, so a self-hosted copy of pqp contacts no
            Google advertising server and sets no Google cookie.
          </p>
        </>
      ),
    },
    {
      id: "what-we-dont-do",
      heading: "What we do not do",
      body: (
        <ul>
          <li>
            <strong>No profile of you from us.</strong> There is no session
            recorder: nothing records how you use the site or what you type. (A
            screen you share in a watch party is recorded, as the broadcast it
            is. See &quot;Voice calls&quot;.) The error
            reports described under &quot;What we collect&quot; carry a random
            session id, and our code never attaches your account to them. A
            request address inside a report can still hold your account id, as
            described there, and feedback you send carries the session id. The
            two analytics tools
            described
            there count visits and cannot identify visitors. The exception is
            the Google Ads tag, described in the same place: it gives every
            visitor an identifier and reports page views to Google, and Google
            can use them for advertising audiences.
          </li>
          <li>
            <strong>No selling data.</strong> We do advertise, and we count how
            many sign-ups the advertising produced, through the Google Ads tag
            above. Our code gives Google no account data, and we do not sell or
            rent personal data.
          </li>
          <li>
            <strong>No device fingerprinting, and we never ask for your location.</strong>{" "}
            Our code does not probe your device for a fingerprint, and never
            asks your browser or phone for your location. The analytics tools
            described under &quot;What we collect&quot; work out your country
            from your IP address, for aggregate counts. Our server also stores
            the two-letter country of your connection on your account, to
            choose where voice calls run. Your account holds nothing more
            precise than a country. Outside our own systems, the third parties
            listed below see your IP address, and what they work out from it is
            theirs, as described for Grafana under &quot;Error
            reporting&quot;.
          </li>
          <li>
            <strong>No recording of ordinary calls.</strong> A call in a DM or
            in a voice channel is not recorded or stored by us, on either path.
            Watch parties are the exception: they are broadcasts, and we record
            them. See below.
          </li>
          <li>
            <strong>No stored IP addresses in our database.</strong> There is
            no IP address column on the pqp.gg API. A few log lines do hold an
            IP address, as described under &quot;What we collect&quot;. Third
            parties listed below still see your IP when your browser talks to
            them. The Android
            download button on pqp.gg also sends a count to our operator
            dashboard, which rate-limits that count by IP for a minute.
          </li>
          <li>
            <strong>No automated decisions about you as a person.</strong>{" "}
            Nothing here profiles you or decides whether you may keep an
            account. Moderation of people is done by a person. A file can be
            dropped or flagged by the image check before a person sees it, and
            a message or name can be refused by the built-in text filter (an
            optional setting, off unless switched on for a server or for pqp; a
            list of slurs and threats, matched on the text itself, and never
            applied to direct or group messages). Those are checks of the content, not of
            you.
          </li>
        </ul>
      ),
    },
    {
      id: "voice",
      heading: "Voice calls",
      body: (
        <>
          <p>
            Voice and video take one of two paths on pqp.gg. On the direct
            path, audio and screen-share video go{" "}
            <strong>straight from your device to the other people</strong> in
            the channel over WebRTC, encrypted by the browser (DTLS-SRTP), and
            pass through no server of ours at all. On the relayed path they are
            relayed by a <strong>media server we run ourselves</strong>. We run
            three: in São Paulo, Brazil, in Miami, United States, and in London,
            United Kingdom. A call starts on the path our rules pick, and a
            call in a server can move from the direct path to the relayed path
            while it is running.
          </p>
          <p>Where a call starts:</p>
          <ul>
            <li>
              A call in a DM or a group DM is always direct between the people
              on it, and never moves.
            </li>
            <li>
              A voice channel in a server with fewer than 10 members starts
              direct between the people on it.
            </li>
            <li>
              A voice channel in a server with 10 members or more starts on the
              media server.
            </li>
            <li>
              So does any voice channel in a community, whatever its size. A
              community here means a server that has been given a public address
              at <strong>pqp.gg/c/…</strong>, whether or not it also appears in
              the public directory. The address is what lets strangers in, so it
              is what we treat as the sign of a room that can fill up.
            </li>
            <li>
              A watch party channel, where watch parties are switched on, uses
              the media server whatever the size of the server, because the
              broadcast is made there.
            </li>
            <li>
              Anyone who can manage a server&apos;s channels, normally its owner
              and its admins, can pin either path per channel, under{" "}
              <strong>Voice room size</strong> in the channel settings, and that
              choice replaces the rules above. People joining do not move a
              channel that is pinned to direct.
            </li>
          </ul>
          <p>
            <strong>A call can move while it is running.</strong> A voice
            channel in a server that started direct moves to the media server
            when a fourth person joins, or when somebody turns on a camera or
            starts a screen share that a direct call cannot carry. Everyone in
            the call is told and their apps reconnect to the media server. We
            move a call only if the media server has room for it. If it does
            not, the call stays direct and the camera or share is refused.
            People whose app cannot follow the move are dropped from the call
            and can rejoin. A call that has moved stays on the media server
            until the room empties. It never moves back. A call in a DM or a
            group DM never moves. From the moment a call moves, everything said
            below about the relayed path applies to it.
          </p>
          <p>
            <strong>Which media server.</strong> A relayed call runs on one of
            the three, and everyone in it goes through that one. We look at the
            members of the server who were active in the last 30 days, and at
            the country stored on each of their accounts (see &quot;What we
            collect&quot;). If at least five have a known country and at least
            60% of them belong to one region, the call opens there. If there is
            no such majority, it opens in our default region. If fewer than five
            have a known country, it opens in the region for the country of the
            first person who joins. The person who runs pqp.gg can also pin a
            channel to one region by hand. The region is fixed until the room
            empties. Watch parties always run in São Paulo.
          </p>
          <p>
            <strong>
              What the relayed path means for you, in plain terms.
            </strong>{" "}
            To pass your audio and video on to everyone else, the media server
            decrypts what you send and encrypts it again for each person
            receiving it. That is what a media server does; there is no way to
            relay media without handling it. So on the relayed path the
            encryption is between you and our server rather than end to end
            between the participants, and the sentence that used to sit here, that your
            audio could not reach us even if we wanted it to, has stopped being
            true of every call.
          </p>
          <p>
            <strong>
              What we do with an ordinary call: pass it on and drop it.
            </strong>{" "}
            A call in a DM or in a voice channel is not recorded, not stored,
            and no person listens. Nothing records it and no media from it is
            written to disk. None of the tokens we issue to join a room carries
            permission to record. Media exists in the media server&apos;s memory
            for as long as it takes to forward a packet. We also cannot go back
            afterwards and retrieve such a call, because no copy of it was ever
            made.
          </p>
          <p>
            <strong>Watch parties are recorded.</strong> A watch party is a
            broadcast to an audience, not a call. When the host starts sharing,
            our server starts a recorder on the São Paulo media server. The
            recorder makes the video stream the audience watches, and the same
            files are kept afterwards as the recording. It holds what the
            audience receives: the shared screen and its sound, the host&apos;s camera if it is on, and
            the voices of the host and of guests the host puts on air, while
            they are on air. People who watch are not recorded, though we note
            who is watching to count the audience, as described under
            &quot;What we collect&quot;. The recording is
            stored in Cloudflare R2, in its Eastern North America location, and
            deleted a few hours after the broadcast ends, unless it is kept. It is
            kept, for 30 days, when somebody who can start watch parties or
            manage that channel, normally the server&apos;s owner and its admins,
            switches &quot;Keep recording&quot; on after the broadcast, or when
            the server is set to keep its recordings. Those same people can
            watch it back and download it for as long as it is there.
          </p>
          <p>Three honest caveats:</p>
          <ul>
            <li>
              <strong>STUN and TURN.</strong> To connect two devices behind home
              routers, browsers use STUN servers, and when a direct path is
              impossible (common on mobile networks) the encrypted audio is
              relayed through a <strong>TURN</strong> server. Those third
              parties see the IP addresses of the people on the call, and the
              TURN relay carries the media, but it is still encrypted between
              the participants, so the relay cannot listen to it. Our STUN/TURN
              providers today are <strong>Cloudflare Realtime TURN</strong>,
              then Metered / Open Relay if Cloudflare is not configured or does
              not answer, then a
              static relay (ExpressTURN on pqp.gg) as the fallback, plus public
              STUN servers run by Google and Cloudflare. On the relayed path
              the same relays can carry the connection between you and our
              media server. There the encryption ends at our media server, as
              described above, and the relay still cannot listen.
            </li>
            <li>
              <strong>Who looks after the machines.</strong> Each media server
              is a virtual machine we rent from <strong>Vultr</strong>, in São
              Paulo, Miami and London, and administer ourselves. Vultr provides
              the hardware, the network and the building. The software running
              on them is ours.
            </li>
            <li>
              <strong>This is a promise, not a proof.</strong> On the direct
              path we could not record your call if we wanted to, because it
              never reaches us. On the relayed path we could, and for ordinary
              calls we do not. Anyone with administrative access to those
              machines could add a recorder, and what stands between you and
              that is the word of the person who runs pqp.gg plus the
              configuration described above. We would rather say so plainly than
              let the old sentence go on covering both cases.
            </li>
          </ul>
          <p>
            This changed on <strong>5 September 2026</strong>, when the media
            server went into production. Before that date every call on pqp.gg
            was direct between the participants.
          </p>
        </>
      ),
    },
    {
      id: "jam",
      heading: "Jam",
      body: (
        <>
          <p>
            Jam is where people record parts of a song together: audio, and video if you turn your camera on. The recordings, the song&apos;s title and artist, and the labels on the parts are stored on our servers and in our file storage. A song in a server&apos;s Jam channel is heard by the people who can see that channel.
          </p>
          <h3>Publishing at jam.pqp.gg</h3>
          <p>
            A song can also be made public at <strong>jam.pqp.gg</strong>, where <strong>anyone, without an account,</strong> can listen and watch, and search engines can index the page. The person who started a channel song can publish it, and any account can start a public song.
          </p>
          <ul>
            <li>
              For a part recorded by somebody else to be public, that person has to say yes: audio and video, or audio only. No answer means no. The person who started the song also decides which parts are in it, and can let parts from outside in automatically.
            </li>
            <li>
              Each person is named by <strong>display name, public handle if they claimed one, and avatar</strong>. The page has no account id and no email.
            </li>
            <li>
              A song published from a channel shows the server&apos;s name and icon, unless the person who started it hides them.
            </li>
            <li>
              The pages show how many times a song was played and liked. A play is counted using a one-way keyed hash of your account or IP address, kept for a few hours. A like is stored with your account. To record, like or report you need an account.
            </li>
          </ul>
          <p>
            Before it is public, the cover picture and frames from each video are checked by the image-safety service named under &quot;Who else sees your data&quot;. <strong>Audio is not checked by anything</strong>, and titles and labels do not go through the text filter. A person reviews what new accounts publish before it shows.
          </p>
          <h3>Taking it down</h3>
          <p>
            You can change your answer about your parts at any time, or delete your own part. The person who started a song can remove any part or unpublish the song, and we can too. The public pages stop showing it within about a minute. A media link that was already handed out can keep working for up to an hour, and a deleted file is erased from storage about a day later.
          </p>
          <p>
            <strong>What can remain:</strong> copies somebody already saved; our database backups, for up to 30 days; a record of what was taken down and why; and a picture or video that our check rejected, which we keep as evidence. If you delete your account your parts go with it. A song you started in a channel stays there with other people&apos;s parts, shown as from a deleted account.
          </p>
          <p>
            If you join the Jam beta list we store the instruments you picked, the server if you named one, and which link brought you. We may also record which steps of Jam you reached, without any song or message content, for 90 days.
          </p>
        </>
      ),
    },
    {
      id: "bots",
      heading: "Server bots",
      body: (
        <>
          <p>
            The people who run a server can add a bot to it: an AI that answers in the channels they choose. Bots are not available to everyone yet: they are switched on server by server. Direct messages and group messages never reach one.
          </p>
          <p>
            <strong>When it runs:</strong> when somebody in one of those channels mentions it or replies to it, says its name if the server&apos;s staff turned that on, or writes again right after it answered them; and when staff try it out before creating it. Its reminders and welcome message do not call the AI.
          </p>
          <p>
            <strong>What is sent to Anthropic</strong>, whose Claude model writes the answers: the server and channel names, the bot&apos;s personality and notes written by the staff, and the last 20 messages of the channel with their authors&apos; names and handles, <strong>including messages from people who did not call the bot</strong>. That can include polls, up to two images, and the transcript of a voice message when transcription is on and its sender left it on. When asked, the bot can also look up channels and members and read or search older messages in other channels that both it and the person asking can read, and those are sent too.
          </p>
          <p>
            <strong>What we keep:</strong> the bot&apos;s answers are ordinary messages in the channel. They are the bot&apos;s, so deleting your account does not remove them, even if they quote or name you. For each call we keep who called, the channel, the time and how much it used, without the text of messages, plus the text of any reminder or action you asked for. Those are deleted with the bot or your account. A daily list of who called it, used to count people, is kept for 90 days.
          </p>
          <p>
            <strong>How to keep your messages out:</strong> a bot only gets messages from channels its role can see. There is no per-person switch, so write where the bot cannot see, or ask the staff to hide a channel from it or to remove it. Turning off transcription of your voice messages keeps their words out.
          </p>
        </>
      ),
    },
    {
      id: "legal-bases",
      heading: "Why we process your data, and the legal basis",
      body: (
        <>
          <p>
            Here is what we actually use your data for. LGPD art. 7 says every
            one of these purposes has to rest on a specific legal basis, so we
            have named it in parentheses at the end of each one — but the plain
            sentence in front of it is the part that answers the question you
            actually have.
          </p>
          <ul>
            <li>
              <strong>Running pqp itself.</strong> Creating your account,
              delivering your messages, keeping your history so it is there when
              you reload, connecting your voice calls, recording watch parties
              so they can be watched back, remembering your settings, and
              keeping the counts behind your own year in review. This is the
              basic service you signed up for.{" "}
              <em>(This rests on our contract with you: art. 7, V.)</em>
            </li>
            <li>
              <strong>
                Keeping the service running, and keeping people from abusing it.
              </strong>{" "}
              Rate limits, blocking attacks, debugging problems (including the
              error reports and site analytics described above), protecting
              other users from harm.{" "}
              <em>
                (Basis: our legitimate interest, art. 7, IX — weighed against
                your rights, and limited to what that actually needs.)
              </em>
            </li>
            <li>
              <strong>Enforcing our rules.</strong> Reviewing reports, and
              keeping ban and audit records so a moderation decision can be
              checked later instead of just taken on trust.{" "}
              <em>(Basis: legitimate interest, art. 7, IX.)</em>
            </li>
            <li>
              <strong>
                Acting on a credible threat to someone&apos;s life or physical
                safety
              </strong>
              , including a report involving a minor.{" "}
              <em>
                (Basis: protecting life or physical safety, art. 7, VII, and,
                where the law requires us to report it, legal obligation, art.
                7, II.)
              </em>
            </li>
            <li>
              <strong>Complying with the law.</strong> Responding to a lawful
              order, or keeping the records the law makes us keep.{" "}
              <em>(Basis: legal obligation, art. 7, II.)</em>
            </li>
            <li>
              <strong>
                Defending ourselves, or asserting a claim, if there is ever a
                dispute.
              </strong>{" "}
              <em>
                (Basis: exercising rights in a judicial, administrative or
                arbitration proceeding, art. 7, VI.)
              </em>
            </li>
            <li>
              <strong>Understanding how calls are used.</strong> Counting, for
              each account and each day, how long your microphone was open in
              calls, and how long you shared your screen with it closed. This
              shows whether people talk or just watch, so we know what to improve
              in calls. We keep only the minutes: no audio, nothing that was
              said, and not who was with you.{" "}
              <em>
                (Basis: legitimate interest, art. 7, IX. Object by turning off
                &quot;Count my year&quot; in Settings, under Privacy, or by
                writing to us.)
              </em>
            </li>
            <li>
              <strong>Measuring our advertising.</strong> Counting how many
              sign-ups an ad campaign produced, through the Google Ads tag
              described above. The tag reports each page view to Google, and
              one sign-up event. Google
              sees your IP and the page, as set out under &quot;Advertising
              measurement&quot;.{" "}
              <em>
                (Basis: legitimate interest, art. 7, IX. Object by blocking the
                tag in your browser, or by writing to us.)
              </em>
            </li>
            <li>
              <strong>Anything optional you switch on</strong>, like desktop
              notifications, which your browser asks you to allow separately,
              or a game account you choose to connect.{" "}
              <em>
                (Basis: your consent, art. 7, I — withdraw it any time in
                Settings or in your browser.)
              </em>
            </li>
          </ul>
          <p>
            Under UK law the same nine activities rest on the equivalent bases
            in UK GDPR art. 6 — contract, legitimate interests, legal
            obligation, vital interests and consent, in that order. The
            processing is the same either way; only the article numbers change.
          </p>
          <p>
            Where we rely on legitimate interests, you can object — write to{" "}
            <strong>contato@pqp.gg</strong> and we will look at the specific
            processing you are objecting to.
          </p>
        </>
      ),
    },
    {
      id: "who-sees",
      heading: "Who else sees your data",
      body: (
        <>
          <p>
            We use third-party services to run pqp.gg. Each one receives data for the job described next to it, and its own
            terms and privacy policy also apply to what it receives:
          </p>
          <ul>
            <li>
              <strong>Clerk</strong> — authentication. Holds your email and
              credentials. Your browser loads the sign-in screens, and profile
              pictures Clerk hosts, from Clerk directly.
            </li>
            <li>
              <strong>Vultr</strong>: the server that runs our application,
              and the managed Postgres database it uses, both in{" "}
              <strong>São Paulo, Brazil</strong>. Vultr also provides the
              virtual machines our voice media servers run on, in{" "}
              <strong>São Paulo, Miami and London</strong>. The software on
              them is ours. Vultr provides the machines and the network. On the
              relayed path your audio and screen-share video pass through one of
              the media servers to be relayed, and watch parties are recorded
              on the São Paulo one, as described under &quot;Voice calls&quot;
              above.
            </li>
            <li>
              <strong>Umami</strong> — cookieless visit counts, run by its
              makers as Umami Cloud. Set out under &quot;Site analytics&quot; above.
            </li>
            <li>
              <strong>Cloudflare</strong> — serves the web app and the marketing
              site. Cloudflare Web Analytics is added to each page at their edge
              rather than bundled in our source. The app&apos;s requests to our
              server, and its real-time connection, messages included, also
              pass through Cloudflare&apos;s network on the way to our server.
            </li>
            <li>
              <strong>Grafana Labs</strong>: error reports from the web app,
              through Grafana Faro, sent to a collector in São Paulo. Set out
              under &quot;Error reporting&quot; above. Grafana Cloud also
              receives the logs of our API server and keeps them for 14 days,
              as described under &quot;Technical&quot; above.
            </li>
            <li>
              <strong>Cloudflare R2</strong>: object storage for file
              attachments, if attachments are enabled. Your browser uploads and
              downloads attachment bytes <em>directly</em> to that storage using
              short-lived signed links, so the storage provider sees your IP
              address while a file transfers. R2 also holds watch party
              recordings and our nightly database backups, in its Eastern North
              America location.
            </li>
            <li>
              <strong>Push services</strong>: only if you turn on push
              notifications. A notice to an iPhone goes through Apple, a notice
              to the Android app goes through Google&apos;s Firebase Cloud
              Messaging, and a notice to a browser goes through the push service
              that browser uses. Notices to a browser are encrypted so the push
              service cannot read them. Notices to phones are not encrypted that
              way, so Apple or Google can read the names a notice carries. No notice carries the text of a message.
            </li>
            <li>
              <strong>Cloudflare Realtime TURN</strong>, Metered / Open Relay,
              or ExpressTURN as fallback, plus Google and Cloudflare public
              STUN — voice connection setup and relay, as described above.
            </li>
            <li>
              <strong>Cloudflare Workers AI</strong>: transcription of voice
              messages, when transcription is on. The message&apos;s audio goes
              to Cloudflare, which runs the speech recognition model (Whisper)
              and sends back the text. It only happens if whoever sent the
              message left transcription on: it starts on, and it can be turned
              off. In a conversation, the audio is transcribed as soon as it is
              sent, if somebody in the conversation wants to see the text. In a
              server channel, only when somebody asks. The text is stored with
              the message and deleted with it. Cloudflare runs the model outside
              Brazil. Videos posted to a community&apos;s Baú can get automatic subtitles the same way, where that is switched on: the video&apos;s audio goes to Cloudflare.
            </li>
            <li>
              <strong>OpenAI</strong>: the automated image-safety check. The picture being checked (an uploaded image, a custom emoji, or a public Jam cover or video frame) is sent to OpenAI&apos;s moderation service.
            </li>
            <li>
              <strong>Anthropic</strong>: the AI behind server bots. What it receives is set out under &quot;Server bots&quot; above. Anthropic is a company in the United States.
            </li>
            <li>
              <strong>OpenRouter</strong>: translation of Baú posts, when a community has translation on. The post&apos;s title and text, and video subtitles, go to OpenRouter, which passes them to a language model, by default one from Google.
            </li>
          </ul>
          <p>Some third parties are contacted by your browser directly:</p>
          <ul>
            <li>
              <strong>KLIPY, GIPHY and Tenor</strong> — GIF search runs through
              our server and is answered by KLIPY (so the provider sees the
              search term from us, not from you), but the GIF image itself
              loads straight from the provider&apos;s CDN, so it sees the IP
              address of everyone who views it in the channel. GIFs picked
              before the switch to KLIPY still load from GIPHY or Tenor.
            </li>
            <li>
              <strong>DiceBear</strong> — the preset avatars in Settings are
              images on their service. If you pick one, your avatar stays a
              link to DiceBear, so everyone who sees it loads it from
              DiceBear.
            </li>
            <li>
              <strong>Google Ads</strong> loads its tag on every page of pqp.gg,
              so Google sees your IP address and every page you load, can use
              those visits to build remarketing audiences, and is told once
              when an account is created. Set out in full under
              &quot;Advertising measurement&quot; above.
            </li>
            <li>
              <strong>YouTube</strong>: the music queue in a voice call plays
              each track in YouTube&apos;s own player on your device. While a
              queue is playing in a call you are in, your browser loads
              YouTube&apos;s player script and the player itself from{" "}
              <code>www.youtube.com</code>, and track thumbnails from{" "}
              <code>i.ytimg.com</code>, so Google sees your IP address and can
              set its own cookies. This is YouTube&apos;s standard player, not
              its privacy-enhanced one. When you add a link or search in the
              queue, our server sends that link or search term to YouTube, and
              to Spotify for a Spotify link, so they see it from us and not
              from you.
            </li>
            <li>
              <strong>YouTube, Twitch, TikTok and Instagram embeds in Baú</strong>:
              Baú is a community&apos;s feed of posts, and a post can carry a
              video from one of these. Your browser loads that player directly
              from the provider as the post scrolls into view: YouTube through{" "}
              <code>www.youtube-nocookie.com</code>, YouTube&apos;s
              privacy-enhanced address, Twitch from{" "}
              <code>player.twitch.tv</code> or <code>clips.twitch.tv</code>,
              TikTok from <code>www.tiktok.com</code> and Instagram from{" "}
              <code>www.instagram.com</code>. That provider sees your IP address
              and handles it under its own terms. A locked post shows only a
              YouTube thumbnail, loaded from <code>i.ytimg.com</code>.
            </li>
            <li>
              <strong>Steam, Battle.net, and Twitch</strong> — only if you
              click Connect. Your browser goes to that provider and comes back
              with proof of who you are. We do not keep their access tokens.
            </li>
            <li>
              <strong>GitHub Sponsors</strong> and your bank, if you donate —
              those payments happen on their sites, not on pqp. We do not
              receive a list of who gave.
            </li>
            <li>
              <strong>The Android download counter</strong> on pqp.gg posts a
              one-byte beacon to our operator dashboard when you tap the APK
              button. It carries no account. The dashboard rate-limits by IP
              for a minute.
            </li>
          </ul>
          <p>
            We deliberately <em>do not</em> hot-link link-preview images: those
            are proxied through our server, so opening a channel never tells the
            linked site who you are.
          </p>
          <p>
            We also disclose data when a valid legal order requires it, or where
            it is necessary to protect someone from serious harm. We do not sell
            personal data.
          </p>
        </>
      ),
    },
    {
      id: "where-processed",
      heading: "Where your data is processed",
      body: (
        <>
          <p>
            <strong>
              Your data is processed in several countries, and probably not
              yours.
            </strong>{" "}
            Clerk, Cloudflare, our object-storage and STUN/TURN providers,
            Google (Fonts, the Google Ads tag and YouTube), Umami and the other
            embed providers operate globally and typically process data in the
            United States and Europe. The application server and the database
            run on <strong>Vultr</strong> in{" "}
            <strong>São Paulo, Brazil</strong>. Error reports from the web app go
            to a Grafana collector in São Paulo. The person who operates pqp.gg
            is in the United Kingdom, so anything handled by a human is handled
            there.
          </p>
          <p>
            Some of your data does leave Brazil as a matter of routine:
          </p>
          <ul>
            <li>
              A relayed voice call can run on our media server in Miami or
              London instead of São Paulo, depending on where the server&apos;s
              members are. See &quot;Voice calls&quot;.
            </li>
            <li>
              Watch party recordings, and the nightly backups of our whole
              database (messages included), are stored in Cloudflare R2 in its
              Eastern North America location.
            </li>
            <li>
              When voice message transcription is on, the message&apos;s audio
              leaves Brazil: it goes to Cloudflare Workers AI, which runs the
              model outside the country, typically in the United States or
              Europe. That is an international transfer of personal data (LGPD
              art. 33), and it rests on the same basis as the others, just
              below.
            </li>
            <li>
              Pictures being checked, what a server bot reads, Baú video audio being subtitled and Baú text being translated also go to the services named above, outside Brazil.
            </li>
          </ul>
          <p>
            The honest basis for those transfers: these are ordinary commercial
            services, used on the published terms each of them offers, and it is
            those terms that the transfers rest on. There is no bespoke transfer
            agreement negotiated for pqp, because there is no company to sign
            one and no lawyer to draft it. The person who reads a report or
            answers a deletion request is in the UK, and that is a transfer too.
          </p>
        </>
      ),
    },
    {
      id: "retention",
      heading: "How long we keep things",
      body: (
        <>
          <ul>
            <li>
              <strong>Account and profile</strong> — until the account is
              deleted.
            </li>
            <li>
              <strong>The 18+ declaration</strong> — the yes-or-no answer and
              when you gave it, until the account is deleted. The date of birth
              itself is kept only where the answer was that you are under 18.
            </li>
            <li>
              <strong>Messages in a server</strong> — indefinitely by default.
              Each server owner can set a{" "}
              <strong>message retention window</strong> for their server, after
              which a daily job deletes messages older than that window. Pinned
              messages are exempt. The default is no window, so nothing is
              deleted unless the owner asks for it.
            </li>
            <li>
              <strong>Direct messages and group DMs</strong> — kept
              indefinitely.{" "}
              <strong>Server retention windows do not apply to DMs.</strong>{" "}
              Removing a DM from your sidebar hides it from your view; it does
              not delete the conversation for the other person. Deleting
              individual messages you sent does delete them.
            </li>
            <li>
              <strong>Attachments</strong> — as long as the message they belong
              to. Once the message is gone, an hourly job deletes the stored
              file.
            </li>
            <li>
              <strong>Server audit logs</strong> — 90 days, then automatically
              deleted.
            </li>
            <li>
              <strong>Link-preview cache</strong> — refreshed after 7 days;
              entries are not currently purged. They contain page metadata, not
              personal data about you.
            </li>
            <li>
              <strong>Service status samples</strong> — 30 days. These contain
              no user or server information.
            </li>
            <li>
              <strong>Bans</strong> — kept until the server owner lifts them, so
              that a ban survives the banned person leaving.
            </li>
            <li>
              <strong>Watch party recordings</strong>: a few hours after the
              broadcast ends, then deleted. A recording that is kept, because
              the server&apos;s staff switched &quot;Keep recording&quot; on or
              the server is set to keep them, stays 30 days.
            </li>
            <li>
              <strong>Activity days and first steps</strong>: until your
              account is deleted.
            </li>
            <li>
              <strong>Year in review counts and watched parties</strong>: until
              your account is deleted. The saved year in review: until then, or
              until you turn it off.
            </li>
            <li>
              <strong>AutoMod alert cards</strong>: as long as any other
              message in that channel. A server&apos;s message retention window,
              if it has one, deletes them like any other message.
            </li>
            <li>
              <strong>Your country</strong>: kept up to date while you use the
              app, and deleted with your account. Only members seen in the last 30 days
              count when a call picks its region.
            </li>
            <li>
              <strong>Server logs</strong>: 14 days in Grafana Cloud. The API
              server&apos;s own copy is limited by size, up to 100 MB per
              service, which at our volume covers several months.
            </li>
            <li>
              <strong>Database backups</strong>: every night we copy the whole
              database to Cloudflare R2, in its Eastern North America location,
              and keep each copy for 30 days. The server that makes the copy
              also keeps the last 7 days of copies. Vultr, which runs the
              database, keeps its own backups too, for at most 14 days.
            </li>
          </ul>
          <p>
            <strong>What survives your account being deleted.</strong> Deleting
            your account removes your profile, your settings and every message
            you wrote, anywhere. A few records stay, each because the law allows
            data to be kept where it is needed to comply with a legal obligation
            or to exercise rights in a proceeding (LGPD art. 16; the UK GDPR has
            the same carve-out in art. 17(3)):
          </p>
          <ul>
            <li>
              <strong>Audit entries for moderation actions you took</strong> in
              someone else&apos;s server. The entry stays and your user id is
              removed from it, and the log is still deleted after 90 days like
              every other entry. It is the only record that a moderator deleted
              a message or banned a member; if deleting an account erased it,
              abusing a server would be one click away from being erased too.
            </li>
            <li>
              <strong>Bans and timeouts you issued against other people</strong>,
              with your id removed. That record is a fact about the person who was banned
              and about the server, not about you — removing it would silently
              readmit everyone you had ever banned.
            </li>
            <li>
              <strong>Reports other people filed about you</strong>, including
              the copy of the reported content kept as evidence, with your id
              removed. A report has to outlive what it points at, or deleting
              your account would be a way to destroy the record of your own
              conduct. Reports that have been resolved are deleted after 90
              days.
            </li>
            <li>
              <strong>Reports you filed about other people</strong>, with your
              id removed. Those are records of somebody else&apos;s conduct, and
              an open queue must not empty itself because the person who
              reported it left.
            </li>
          </ul>
          <p>
            A few more things outlast a deletion, not for a legal reason:
          </p>
          <ul>
            <li>
              <strong>Watch party recordings you appear in</strong>, as host or
              as a guest on air. They belong to the server&apos;s channel, and
              are deleted when their 30 days run out.
            </li>
            <li>
              <strong>The record of watch parties you presented</strong>: the
              channel, when it started and ended, and, for some broadcasts, your
              account id. It stays after the files are deleted, and deleting
              your account does not remove it yet. It has no link to your
              account in the database, so nothing removes it automatically. You
              can write to us to have it removed.
            </li>
            <li>
              <strong>AutoMod alert cards about you.</strong> AutoMod, not you,
              is the author of the card it posts when it blocks your message,
              so it is not one of the messages deleting your account removes. It
              keeps your name, your tag and the text AutoMod blocked, until
              the server&apos;s retention window deletes it, if the server has
              one. The server&apos;s staff can delete it sooner, and you can
              write to us to have it removed.
            </li>
            <li>
              <strong>What a server bot wrote to you.</strong> Its answers are the bot&apos;s messages, so they stay, and the daily list of who called a bot is kept up to 90 days.
            </li>
            <li>
              <strong>Feedback you sent and calls you rated</strong>, with your
              id removed. The text, notes and device details stay, so a bug
              report can still be worked on.
            </li>
            <li>
              <strong>Database backups.</strong> A backup made before you
              deleted your account still holds your data, until that backup is
              deleted 30 days after it was made. We use backups only to recover
              the service after a failure, never to bring back one account.
            </li>
          </ul>
          <p>
            Beyond those, we may keep the minimum needed to comply with a legal
            obligation, or to exercise rights in a proceeding.
          </p>
        </>
      ),
    },
    {
      id: "rights",
      heading: "Your rights, and how to use them",
      body: (
        <>
          <p>
            LGPD art. 18 gives you the rights below, and UK GDPR arts. 15–21
            give you the same ones under different names. The two heaviest —{" "}
            <strong>
              getting a copy of your data, and deleting your account
            </strong>{" "}
            — are self-serve in the app, in <strong>Settings</strong> under{" "}
            <strong>&quot;Your data&quot;</strong>. Others are self-serve
            elsewhere in Settings, and the rest are handled by a person. Where a
            control does not exist, we say so rather than describe a button we
            have not built.
          </p>
          <ul>
            <li>
              <strong>
                Confirmation that we process your data, and access to it (art.
                18, I and II)
              </strong>{" "}
              — self-serve: <strong>Download my data</strong> in Settings, under
              &quot;Your data&quot;, builds a file of the account data, settings
              and messages we hold about you, including your 18+ declaration.
              For anything that file does not cover, email{" "}
              <strong>contato@pqp.gg</strong>.
            </li>
            <li>
              <strong>
                Correction of incomplete or out-of-date data (art. 18, III)
              </strong>{" "}
              — self-serve: change your display name, tag, public handle, avatar,
              banner and settings in Settings inside the app. For anything you cannot
              change there, email us.
            </li>
            <li>
              <strong>
                Anonymisation, blocking or deletion of unnecessary or excessive
                data (art. 18, IV)
              </strong>{" "}
              — email us describing what you want removed. You can also delete
              your own messages one by one in the app, or delete the whole
              account yourself — see art. 18, VI below.
            </li>
            <li>
              <strong>Portability (art. 18, V)</strong> — self-serve:{" "}
              <strong>Download my data</strong> gives you one structured,
              machine-readable JSON file. It holds your profile, your settings,
              your 18+ declaration, the servers you are in and your role in
              each, every message you wrote with the channel and server it was
              in and the files attached to it, linked game accounts, the
              conversations you took part
              in, who you have blocked, reports you filed, moderation actions you took, the days
              you were active, and your year in review counts, saved years and
              the watch parties you watched. It does not yet include your public{" "}
              <code>@handle</code>, your banner, depoimentos, the campaign
              parameters from your sign-up, your stored country, your first-step times, your push registrations, your watch party waitlist answers, watch party recordings, your
              reactions, your friends list, feedback you sent, call ratings, your Jam songs and recordings, or reminders you asked a server bot for. For those, email us. Very large accounts are capped, and the file
              says so when it has been cut short. (Server <em>owners</em> can
              also export a whole server from Server Settings, but that is an
              owner tool covering everyone&apos;s messages in that server — it
              is not a personal data export.)
            </li>
            <li>
              <strong>
                Deletion of data processed with consent (art. 18, VI)
              </strong>{" "}
              — self-serve: <strong>Delete my account</strong> in Settings,
              under &quot;Your data&quot;. You confirm by typing your own{" "}
              <code>name#1234</code> tag. It is permanent, there is no undo, and
              we do not restore deleted accounts from our backups. It is real
              deletion rather than a hidden account: your
              profile, settings, every message you wrote anywhere, your
              reactions, mentions, read markers, memberships, conversation
              participation, invites you created and the files you uploaded all
              go, and your account at Clerk is deleted too. A few moderation
              records stay behind — see &quot;What survives your account being
              deleted&quot; above. <strong>One thing stops it:</strong> if you
              still own a server that other people are in, we refuse and name
              those servers, because taking the server with you would destroy
              everyone else&apos;s messages in it to serve your request.
              Transfer the server to another member, or delete it, and then
              delete your account. A server nobody else is in is not a problem —
              it goes with the account. For anything this does not cover, email{" "}
              <strong>contato@pqp.gg</strong>.
            </li>
            <li>
              <strong>
                Information about who we share data with (art. 18, VII)
              </strong>{" "}
              — the list is in &quot;Who else sees your data&quot; above; write
              to us for more detail.
            </li>
            <li>
              <strong>
                Information about refusing consent and the consequences (art.
                18, VIII)
              </strong>{" "}
              — the only consent-based features are optional ones like desktop
              notifications. Refusing them turns that feature off and nothing
              else.
            </li>
            <li>
              <strong>Withdrawing consent (art. 18, IX)</strong> — turn the
              feature off in Settings or revoke the permission in your browser.
            </li>
          </ul>
          <p>
            <strong>What your export leaves out, and why.</strong> It contains
            the messages <em>you</em> wrote. It does not contain messages other
            people wrote, including the other half of your direct messages.
            Those words are their personal data rather than yours — a right of
            access is a right of access to data about <em>you</em>, and a
            message somebody else wrote is that person&apos;s own expression.
            Leaving it out costs you very little: you can still read every one
            of those messages in the app, exactly as you always could. What
            changes is only whether somebody else&apos;s words become a file
            that can be forwarded, published or handed to a third party in one
            action. For the same reason, a report you filed lists what you said
            and who you reported, but not the copy of the content you reported.
            In place of a transcript, the file lists every conversation you were
            part of, who else was in it, when it last saw traffic and how many
            of the messages were yours. If you genuinely need the other side — a
            court case, a harassment complaint — write to{" "}
            <strong>contato@pqp.gg</strong>, and that request is weighed by
            hand. There is no self-serve route to another person&apos;s
            messages, and there should not be one.
          </p>
          <p>
            <strong>How to make a request.</strong> Email{" "}
            <strong>contato@pqp.gg</strong> from the email address on your
            account, saying what you want. We may ask for information to confirm
            it is really you — we will not ask for more than we need. LGPD art.
            19 gives us up to <strong>15 days</strong> for a complete response
            and UK law allows a month; we work to the shorter one. These are
            statutory limits rather than a service level we invented, and they
            are the only deadlines on this site that we do not get to set.
          </p>
          <p>
            <strong>What we still cannot do.</strong> Deleting your account{" "}
            <em>does</em> take the messages you wrote out of other people&apos;s
            conversations, including their direct messages with you. The honest
            cost is that their side of those threads is left with gaps where
            your half of the conversation was, and there is no way to give
            somebody erasure without that. What we cannot reach is a copy that
            has already left our systems: your messages will still be in an
            export a server owner ran before you left, and in anything another
            member screenshotted. A watch party recording someone downloaded
            keeps your voice and image if you were on air.
            Inside our systems, a database backup made before you left keeps
            your data until it ages out after 30 days.
          </p>
          <p>
            You also have the right to complain to a regulator if you think we
            have handled your data wrongly: in Brazil the{" "}
            <strong>ANPD (Autoridade Nacional de Proteção de Dados)</strong>, in
            the UK the{" "}
            <strong>Information Commissioner&apos;s Office (ICO)</strong>.
          </p>
        </>
      ),
    },
    {
      id: "controls",
      heading: "Controls you have in the app right now",
      body: (
        <ul>
          <li>
            <strong>Blocking.</strong> Blocking someone stops either of you
            opening or sending direct messages to the other, and stops their
            messages notifying you. Be aware of the limit:{" "}
            <strong>blocking is not invisibility</strong> — in a server you both
            belong to, they can still see the messages you post there, and you
            will still see that they posted, collapsed.
          </li>
          <li>
            <strong>DM privacy.</strong> Choose who can start a DM with you:
            everyone, only people who share a server with you (the default), or
            nobody. It governs new conversations; it does not close existing
            ones.
          </li>
          <li>
            <strong>Deleting your own messages</strong>, and leaving any server.
          </li>
          <li>
            <strong>Downloading your data, and deleting your account</strong> —
            in Settings, under &quot;Your data&quot;. Both are described above.
          </li>
          <li>
            <strong>Public handle and game connections.</strong> Claiming a
            handle is optional. Connection visibility is hidden, shared, or
            public. Disconnecting a game account deletes that row.
          </li>
        </ul>
      ),
    },
    {
      id: "security",
      heading: "Security",
      body: (
        <p>
          Traffic is encrypted in transit. Voice is encrypted in transit on both
          paths: end to end between the participants on the direct path, and
          between you and our media server on the relayed one, where it has to
          handle the media in order to relay it. Attachment links are
          short-lived and signed rather than public. Our server refuses to fetch
          link previews from internal network addresses. No system is perfectly
          secure, and this one is maintained by one person with no security team
          behind them. If you find a vulnerability, please tell us at{" "}
          <strong>contato@pqp.gg</strong> before you tell anyone else. If a
          breach creates a real risk to you, we will tell you and the relevant
          regulator, as LGPD art. 48 and UK GDPR arts. 33–34 require.
        </p>
      ),
    },
    {
      id: "self-hosted",
      heading: "Self-hosted instances",
      body: (
        <p>
          If you run pqp yourself, you choose the database, the Clerk
          application, and the hosting, and you are the controller for your
          users. pqp.gg does not receive your users&apos; data. Our advertising,
          analytics and error reporting do not reach your copy either: the Google Ads tag and Umami described above are added to the
          pqp.gg build alone, and Grafana Faro starts only when a build is
          given our collector address, so a self-hosted instance sends them
          nothing. Tell your members how you handle their
          information.
        </p>
      ),
    },
    {
      id: "changes",
      heading: "Changes",
      body: (
        <p>
          We may update this policy. The &quot;Last updated&quot; date at the
          top will change, and we will give notice in the app before changes
          that materially affect you take effect.
        </p>
      ),
    },
    {
      id: "contact",
      heading: "Contact",
      body: (
        <p>
          Privacy requests, abuse and safety, security reports, and anything
          else on this page: <strong>contato@pqp.gg</strong>. One address, read
          by the one person who runs pqp.gg.
        </p>
      ),
    },
  ],
};
