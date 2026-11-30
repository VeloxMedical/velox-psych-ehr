"""Browser end-to-end test of the main psychiatric workflows on a server with AUTH_MODE=dev and freshly loaded demo data
(npm run seed): therapist note with AI scribe and signing, front-desk intake packet and portal invite, patient portal
activation / booking / questionnaire / message, and billing submission with simulated ERAs.
Run: BASE_URL=http://localhost:8080 python3 tests/e2e_psych.py   (pip install playwright; uses the installed Chrome)."""
import asyncio, json, re
from playwright.async_api import async_playwright
import os
BASE=os.environ.get('BASE_URL','http://localhost:8080')
CHROME=os.environ.get('CHROME_PATH','/usr/bin/google-chrome')
SHOTS=os.environ.get('SHOTS','/tmp')
IDS={'md':'00000000-0000-4000-8000-000000000001','np':'00000000-0000-4000-8000-000000000002','ther':'00000000-0000-4000-8000-000000000003','front':'00000000-0000-4000-8000-000000000004','bill':'00000000-0000-4000-8000-000000000005'}
errs=[]
async def login(b, role):
    ctx=await b.new_context(viewport={'width':1440,'height':1000})
    page=await ctx.new_page()
    page.on('console', lambda m: errs.append(f'{role} console {m.type}: {m.text}') if m.type=='error' else None)
    page.on('pageerror', lambda e: errs.append(f'{role} pageerror: {e}'))
    r=await ctx.request.post(BASE+'/auth/dev-login',data=json.dumps({'id':IDS[role]}),headers={'content-type':'application/json','x-requested-with':'velox'})
    assert r.ok
    await page.goto(BASE+'/#dashboard'); await page.wait_for_selector('.stats')
    return ctx,page
async def toast(page):
    try: return await page.inner_text('#toast.on', timeout=3000)
    except: return ''
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path=CHROME,args=['--no-sandbox'])
        # Therapist: start note from today's schedule for Maria, fill, sign
        ctx,page=await login(b,'ther')
        await page.click('#nav a[data-v="schedule"]'); await page.wait_for_selector('.sched')
        await page.click('li:has-text("Maria Delgado") button[data-a="noteFromAppt"]'); await page.wait_for_selector('#pv')
        await page.click('button[data-a="mseWnl"]'); await page.wait_for_timeout(300)
        for name,val in [('risk_si','Denies'),('risk_hi','Denies'),('risk_level','Low'),('progress','Some progress')]:
            await page.click(f'input[name="{name}"][value="{val}"] >> xpath=..')
        await page.click('input[name="modality"][value="CBT"] >> xpath=..')
        await page.fill('input[data-f="tele_loc"]','Home, Houston TX')
        await page.fill('input[data-f="start"]','09:00'); await page.fill('input[data-f="end"]','09:55')
        await page.fill('textarea[data-f="psynote"]','Private: countertransference noted.')
        await page.click('input[data-f="ai_consent"] >> xpath=..'); await page.wait_for_timeout(400)
        await page.fill('#tx',"Patient: I've been feeling a bit better, but work stress and my boss keep me anxious. I worry a lot about my relationship too. Sleep is okay.")
        await page.click('button[data-a="scribeGen"]'); await page.wait_for_timeout(2500)
        t=await toast(page); print('scribe:',t)
        await page.click('input[data-f="aiReviewed"] >> xpath=..'); await page.wait_for_timeout(1800)
        issues=await page.inner_text('#pv'); 
        if 'Ready to sign' not in issues: print('ISSUES:', issues[:600])
        await page.screenshot(path=SHOTS+'/flow_note.png',full_page=False)
        await page.click('button[data-a="sign"]'); await page.click('#attest >> xpath=..'); await page.click('button[data-a="signGo"]')
        await page.wait_for_timeout(1500); print('sign:', await toast(page))
        body=await page.inner_text('#main'); print('signed view ok' if 'locked' in body and 'Psychotherapy notes (private)' in body else 'SIGNED VIEW PROBLEM '+body[:300])
        await page.screenshot(path=SHOTS+'/flow_signed.png',full_page=False)
        await ctx.close()
        # Front desk: new patient + packet first form (treat) signature
        ctx,page=await login(b,'front')
        await page.click('button[data-a="newPt"]'); await page.wait_for_selector('#f_first')
        await page.fill('#f_first','Testy'); await page.fill('#f_last','McTest'); await page.fill('#f_dob','1990-03-04')
        await page.select_option('#f_payer','Aetna'); await page.fill('#f_mem','W123456'); await page.fill('#f_all','NKA')
        await page.click('button[data-a="ptSave"]'); await page.wait_for_timeout(2000)
        title=await page.inner_text('#mod .mh h2'); print('packet form:', title)
        # fill form generically
        await page.eval_on_selector_all("#mb input[type=checkbox][data-ff]", "els=>els.forEach(e=>{e.checked=true})")
        for el in await page.query_selector_all('#mb select[data-ff]'):
            opts=await el.eval_on_selector_all('option','o=>o.map(x=>x.value).filter(Boolean)'); 
            if opts: await el.select_option(opts[0])
        for el in await page.query_selector_all('#mb input[type=text][data-ff], #mb textarea[data-ff]'):
            if not await el.input_value(): await el.fill('AB')
        radios=await page.eval_on_selector_all('#mb input[type=radio][data-ff]','els=>[...new Set(els.map(e=>e.name))]')
        for n in radios: await page.click(f'#mb input[name="{n}"][value="No"] >> xpath=..')
        c=await page.query_selector('#sigc'); await c.scroll_into_view_if_needed(); bb=await c.bounding_box()
        await page.mouse.move(bb['x']+20,bb['y']+40); await page.mouse.down(); await page.mouse.move(bb['x']+200,bb['y']+80,steps=8); await page.mouse.up()
        await page.click('button[data-a="formSave"]'); await page.wait_for_timeout(1500)
        print('form save:', await toast(page)); print('next modal:', (await page.inner_text('#mod .mh h2')) if await page.is_visible('#ov.on') else 'none')
        err=await page.inner_text('#ferr') if await page.query_selector('#ferr') else ''
        if err: print('FORM ERR', err)
        await page.click('#mod button[data-a="close"]'); await page.wait_for_timeout(300)
        await page.click('.vtabs button[data-v="portal"]'); await page.wait_for_timeout(500)
        await page.click('button[data-a="pInvite"]'); await page.wait_for_timeout(1000)
        code=(await page.inner_text('#mb .secret')).replace('-','')
        print('invite code', code)
        await ctx.close()
        # Portal: activate new patient, see forms, book appt
        ctx=await b.new_context(viewport={'width':1100,'height':900}); page=await ctx.new_page()
        page.on('pageerror', lambda e: errs.append(f'portal pageerror: {e}'))
        page.on('console', lambda m: errs.append(f'portal console: {m.text}') if m.type=='error' else None)
        await page.goto(BASE+'/portal.html'); await page.wait_for_selector('form')
        await page.click('button[data-a="stage"][data-v="activate"]')
        await page.fill('#pa_email','testy@example.com'); await page.fill('#pa_code',code); await page.fill('#pa_dob','1990-03-04'); await page.fill('#pa_pw','green ocean lamp 77'); await page.fill('#pa_pw2','green ocean lamp 77')
        await page.click('form button.p'); await page.wait_for_selector('.phead',timeout=8000)
        await page.screenshot(path=SHOTS+'/portal_home.png')
        await page.click('button[data-a="pv"][data-v="appts"]'); await page.wait_for_timeout(400)
        await page.click('input[data-pb="type"][value="Medication management"] >> xpath=..'); await page.wait_for_timeout(300)
        await page.click('input[data-pb="mode"][value="Telehealth — video"] >> xpath=..'); await page.wait_for_timeout(1500)
        d=await page.query_selector('input[data-pb="date"]')
        if d:
            await d.click(force=True); await page.wait_for_timeout(400)
            await page.click('input[data-pb="time"] >> nth=0 >> xpath=..'); await page.wait_for_timeout(300)
            await page.click('button[data-a="pBook"]'); await page.wait_for_timeout(1200)
            print('booking modal:', await page.inner_text('#mod .mh h2'))
            await page.click('#mod button[data-a="close"] >> nth=-1')
        else: print('NO DATES', await page.inner_text('main'))
        await page.click('button[data-a="pv"][data-v="forms"]'); await page.wait_for_timeout(300)
        await page.click('button[data-a="pQ"][data-v="GAD7"]'); await page.wait_for_timeout(300)
        for i in range(7): await page.click(f'input[name="aq{i}"][value="1"] >> xpath=..')
        await page.click('button[data-a="assessSave"]'); await page.wait_for_timeout(1000); print('portal q:', await toast(page))
        await page.click('button[data-a="pv"][data-v="msgs"]'); await page.fill('#pm_txt','Hello from the portal'); await page.click('button[data-a="pSend"]'); await page.wait_for_timeout(800)
        await page.screenshot(path=SHOTS+'/portal_msgs.png')
        await ctx.close()
        # Billing: submit ready claim, simulate ERA
        ctx,page=await login(b,'bill')
        await page.click('#nav a[data-v="billing"]'); await page.wait_for_timeout(800)
        await page.click('button[data-a="clmSubmitAll"]'); await page.wait_for_timeout(1500); print('submit all:', await toast(page))
        await page.click('button[data-a="stediCheck"]'); await page.wait_for_timeout(1500); print('era:', await toast(page))
        await page.click('input[data-billtab="eras"] >> xpath=..'); await page.wait_for_timeout(300)
        v=await page.query_selector('button[data-a="eraView"]')
        if v: await v.click(); await page.wait_for_timeout(500); await page.screenshot(path=SHOTS+'/flow_era.png')
        await ctx.close()
        await b.close()
    print('\n'.join(errs) or 'no console errors')
asyncio.run(main())
