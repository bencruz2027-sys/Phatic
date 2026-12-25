# Phatic

A private place to stay close to the people you're away from: status, photos, mottos, what's on your mind, messages, plans, waves and points.

The website is plain HTML, CSS and JavaScript on GitHub Pages. Accounts, messages and photos live in Supabase.

## Set it up

You do this once.

### 1. Make the database
1. At [supabase.com/dashboard/new](https://supabase.com/dashboard/new), create an organization: name it Phatic, choose type **Personal** and plan **Free - $0/month**. The plan belongs to the organization, so this is where you choose Free. Then create a project inside it, also called Phatic. You don't need to connect the project to GitHub.
2. Open **SQL Editor**, paste in everything from [`supabase/schema.sql`](supabase/schema.sql), and press **Run**.

### 2. Let it send sign-in emails
Supabase's built-in email only reaches people on your Supabase team, so connect a Gmail account.

1. In that Google account, turn on 2-Step Verification, then create an **App password**.
2. In Supabase, open the **Authentication** settings, find **SMTP**, turn on custom SMTP and enter:

   | Setting | Value |
   |---|---|
   | Sender email and username | the Gmail address |
   | Sender name | Phatic |
   | Host | `smtp.gmail.com` |
   | Port | `465` |
   | Password | the app password |

   Enter the password only in Supabase. Never put it in this repository.
3. In the email templates, paste [`supabase/sign-in-email.html`](supabase/sign-in-email.html) into both **Magic link or OTP** and **Confirm sign up**.

### 3. Tell Supabase where the site is
In **Authentication > URL Configuration**:
- **Site URL:** `https://bencruz2027-sys.github.io/Phatic/`
- **Redirect URLs:** `https://bencruz2027-sys.github.io/Phatic/**`

### 4. Connect the site
Put the project URL and the **publishable** key (`sb_publishable_...`) in [`js/config.js`](js/config.js). Both are meant to be public. The secret key (`sb_secret_...`) must never go in this repository.

### 5. Turn on the website
In this repository: **Settings > Pages > Deploy from a branch**, then `main` and `/ (root)`.

**Sign up first.** The first person to join doesn't need an invite. Everyone after that does.

## Add the iPhone widget

1. Once, in Supabase: **SQL Editor**, paste in [`supabase/widget.sql`](supabase/widget.sql), and press **Run**.
2. Then each person opens Phatic on their iPhone and follows **Home > iPhone widget**. It uses the free Scriptable app.

The widget key in each person's script can only read what their own widget shows. iOS decides when widgets refresh, so changes can take several minutes or longer to appear.

## The rules

| What | Points |
|---|---|
| Replying within 24 hours | +3, once a day |
| Waving after a status change | +1 each time |
| Most you can earn together in a day | 8 |
| Each full 24 hours a message goes unanswered | -3, never below 0 |

A day starts at midnight Chicago time. The limit and the time zone are at the top of `supabase/schema.sql`.

## Change things

- Statuses, wave words: `js/words.js` (new statuses also go in the list in `supabase/schema.sql`; after changing wave words, copy the widget script again)
- Colors and fonts: the top of `css/style.css`

## Test

`npm install && npm test` runs the rules against a real Postgres.
