'use strict';

const assert = require('assert');
const test = require('node:test');
const intake = require('../lib/email-intake');

(function run() {
  const partner = intake.classify({
    to: 'intake@example.com',
    subject: "You've enrolled a DAC Broker",
    text: 'Name: Alex Rivera\nEmail: alex@example.com\nPhone: 202-555-0101'
  });
  assert.strictEqual(partner.type, 'partner');

  assert.strictEqual(
    intake.externalId({ receipt_id: 'receiptabc', from: 'relay@example.com', text: 'same email' }),
    'receipt_receiptabc'
  );
  assert.strictEqual(
    intake.externalId({ message_fingerprint: 'f'.repeat(64), from: 'relay@example.com' }),
    'mail_sha256_' + 'f'.repeat(64)
  );

  const applicant = intake.classify({
    to: 'intake@example.com',
    subject: 'Application Incomplete - BankBreezy',
    text: 'Applicant: Jamie Doe\nEmail: jamie@example.com'
  });
  assert.strictEqual(applicant.type, 'applicant');

  const tallyFunding = intake.classify({
    to: 'intake@myfunding.site',
    from: 'jason@example.com',
    subject: 'Fwd: New Tally Form Submission for Funding for ANY Reason',
    text: 'Desired amount of funding?\n$0 - $25,000\nWhat is your first name?\nAlexander\nPrimary email\narhodges892@gmail.com'
  });
  assert.strictEqual(tallyFunding.type, 'applicant');

  const tallyParsed = intake.parseApplicant({
    subject: 'Fwd: New Tally Form Submission for Funding for ANY Reason',
    text: [
      'Desired amount of funding?',
      '$0 - $25,000',
      'What is your first name?',
      'Alexander',
      'What is your last name?',
      'Hodges',
      'Phone number',
      '[+12108107187](tel:(210)%20810-7187)',
      'Primary email',
      'arhodges892@gmail.com',
      'City',
      'San Antonio',
      'State',
      'TX'
    ].join('\n')
  });
  assert.strictEqual(tallyParsed.name, 'Alexander Hodges');
  assert.strictEqual(tallyParsed.email, 'arhodges892@gmail.com');
  assert.strictEqual(tallyParsed.phone, '+12108107187');
  assert.strictEqual(tallyParsed.desiredFunding, '$0 - $25,000');
  assert.strictEqual(tallyParsed.city, 'San Antonio');
  assert.strictEqual(tallyParsed.state, 'TX');
  assert.strictEqual(tallyParsed.routeDetected, 'Tally Funding Intake');

  const explicitUnknown = intake.classify({
    subject: 'Hello',
    text: 'No known intake signal here.'
  });
  assert.strictEqual(explicitUnknown.type, 'unknown');

  const parsed = intake.parseApplicant({
    subject: 'Submission Started - Giggle',
    text: 'Applicant: Jamie Doe\nEmail: jamie@example.com\nPhone: 202-555-0102\nBusiness Name: Demo LLC'
  });
  assert.strictEqual(parsed.email, 'jamie@example.com');
  assert.strictEqual(parsed.routeDetected, 'Giggle Finance');
  assert.strictEqual(parsed.status, 'Submission started');

  const bankBreezy = intake.parseApplicant({
    subject: 'Fwd: BankBreezy Submission Started for Vincent Tellone',
    text: [
      'Owner Email: vtellone@aol.com',
      'Owner Phone: (224) 389-1784',
      'They stated their lowest monthly revenue in the last 3 months was: $5,000',
      'They indicated the bank account is In Your Personal Name'
    ].join('\n')
  });
  assert.strictEqual(bankBreezy.name, 'Vincent Tellone');
  assert.strictEqual(bankBreezy.lowestMonthlyRevenue, '5000');
  assert.strictEqual(bankBreezy.bankAccountType, 'personal');

  const legacyBankBreezy = intake.parseApplicant({
    subject: 'BankBreezy Submission Started.',
    text: [
      'Based on their answers - we advanced their application for completion with BankBreezy Bigger Funding.',
      'Customer Information: Neal Thakkar of .',
      'Owner Phone: (732) 546-8698',
      'Owner Email: neal@evolvere.co',
      'They stated their lowest monthly revenue in last 3 months was: $50,000+ and their bank account type was: "In Your Business Name".'
    ].join('\n')
  });
  assert.strictEqual(legacyBankBreezy.name, 'Neal Thakkar');
  assert.strictEqual(legacyBankBreezy.businessName, '');
  assert.strictEqual(legacyBankBreezy.email, 'neal@evolvere.co');
  assert.strictEqual(legacyBankBreezy.lowestMonthlyRevenue, '$50,000+ and their bank account type was: "In Your Business Name"');
  assert.strictEqual(legacyBankBreezy.routingOutcome, 'Advanced to BankBreezy Bigger Funding');

  const legacyDeclined = intake.parseApplicant({
    subject: 'BankBreezy Submission Started.',
    text: [
      'Based on their answers - we advanced their application for completion with none-their revenue did not meet the minimum required to apply. We declined them and asked they check back when revenue surpasses minium requirements.',
      'Customer Information: Jared Wagner of Source Nature.',
      'Owner Phone: (253) 397-5739',
      'Owner Email: jared@sourcenature.net',
      'They stated their lowest monthly revenue in last 3 months was: Less than $3,000 and their bank account type was: "In Your Business Name".'
    ].join('\n')
  });
  assert.strictEqual(legacyDeclined.name, 'Jared Wagner');
  assert.strictEqual(legacyDeclined.businessName, 'Source Nature');
  assert.strictEqual(legacyDeclined.status, 'Declined');
  assert.strictEqual(legacyDeclined.routingOutcome, 'Declined - revenue too low');
  assert.match(legacyDeclined.lowestMonthlyRevenue, /Less than \$3,000/);

  const legacyBoilerplateNotFunded = intake.parseApplicant({
    subject: 'BankBreezy Submission Started.',
    text: [
      'Based on their answers - we advanced their application for completion with BankBreezy Bigger Funding.',
      'Customer Information: Neal Thakkar of .',
      'Owner Email: neal@evolvere.co',
      'Once funded, we will notify you about the outcome.'
    ].join('\n')
  });
  assert.strictEqual(legacyBoilerplateNotFunded.status, 'Submission started');

  const explicitFunded = intake.parseApplicant({
    subject: 'Your client has been funded',
    text: 'Client Neal Thakkar has been funded.'
  });
  assert.strictEqual(explicitFunded.status, 'Funded');

  const blankCompany = intake.parseApplicant({
    subject: 'Fwd: BankBreezy Submission Started for Amanda Bravo',
    text: [
      'Client Information:',
      'Name: Amanda Bravo',
      'Owner Email: theamandabravo@gmail.com',
      'Company:',
      '*Details:*',
      '- They stated their lowest monthly revenue in the last 3 months was: $2,000'
    ].join('\n')
  });
  assert.strictEqual(blankCompany.businessName, '');

  const moonshinePrequal = intake.parseApplicant({
    subject: 'Fwd: Funding Pre-Qualification got a new submission',
    text: [
      '---------- Forwarded message ---------',
      'From: Moonshine Capital <admin@distilledfunding.com>',
      'Date: Tue, May 12, 2026 at 4:29 PM',
      'Subject: Funding Pre-Qualification got a new submission',
      'Desired amount of funding?:',
      'Less than $25,000',
      'First Name:',
      'Nicole',
      'Last Name:',
      'Ross',
      'Email:',
      'support@turnthetidehomecarellc.com'
    ].join('\n')
  });
  assert.strictEqual(moonshinePrequal.name, 'Nicole Ross');
  assert.strictEqual(moonshinePrequal.routeDetected, 'Moonshine Pre-Qualification');
  assert.strictEqual(moonshinePrequal.status, 'Submission received');
  assert.strictEqual(moonshinePrequal.desiredFunding, 'Less than $25,000');
  assert.strictEqual(moonshinePrequal.originalEmailDate, 'Tue, May 12, 2026 at 4:29 PM');

  const declined = intake.parseApplicant({
    subject: 'Fwd: BankBreezy Submission Started for EARL WOODMAN',
    text: [
      'Based on their answers they were declined - Revenue was too low',
      'Name: EARL WOODMAN',
      'Owner Email: earljwoodman5@gmail.com'
    ].join('\n')
  });
  assert.strictEqual(declined.status, 'Declined');
  assert.strictEqual(declined.routingOutcome, 'Declined - revenue too low');

  const hubspotForm = intake.classify({
    subject: 'Fwd: You\'ve got a new submission on the HubSpot Form "Pre-Qualification Form"',
    text: 'Funding Requested\n$100,000 - $150,000\nFirst name\nIndia\nLast name\nMackie\nEmail\nthreadtheroys@simplecgllc.com'
  });
  assert.strictEqual(hubspotForm.type, 'applicant');

  const hubspotParsed = intake.parseApplicant({
    subject: 'Fwd: You\'ve got a new submission on the HubSpot Form "Pre-Qualification Form"',
    text: [
      'CONTACT',
      'India Mackie',
      'Funding Requested',
      '$100,000 - $150,000',
      'First name',
      'India',
      'Last name',
      'Mackie',
      'Phone number',
      '9547322924',
      'Email',
      'threadtheroys@simplecgllc.com',
      'City',
      'Hollywood',
      'State/Region',
      'FL'
    ].join('\n')
  });
  assert.strictEqual(hubspotParsed.name, 'India Mackie');
  assert.strictEqual(hubspotParsed.email, 'threadtheroys@simplecgllc.com');
  assert.strictEqual(hubspotParsed.phone, '9547322924');
  assert.strictEqual(hubspotParsed.desiredFunding, '$100,000 - $150,000');
  assert.strictEqual(hubspotParsed.city, 'Hollywood');
  assert.strictEqual(hubspotParsed.state, 'FL');
  assert.strictEqual(hubspotParsed.routeDetected, 'HubSpot Form');
  assert.strictEqual(hubspotParsed.status, 'Submission received');

  const giggleProviderOnly = intake.parseApplicant({
    subject: 'Fwd: Giggle Finance - Bank not connected',
    text: [
      'Funding Request from Nikita Chelsey did not connect their bank account via Plaid, please reach out to them.',
      'info@gigglefinance.com'
    ].join('\n')
  });
  assert.strictEqual(giggleProviderOnly.name, 'Nikita Chelsey');
  assert.strictEqual(giggleProviderOnly.email, '');
  assert.strictEqual(giggleProviderOnly.routeDetected, 'Giggle Finance');
  assert.strictEqual(giggleProviderOnly.status, 'Bank Connection Pending');
  assert.strictEqual(intake.isProviderEmail('info@gigglefinance.com'), true);

  const giggleCreated = intake.parseApplicant({
    subject: 'Fwd: Giggle Finance - Funding Request Created',
    text: 'New Funding Request from Nikita Chelsey has been received.\ninfo@gigglefinance.com'
  });
  assert.strictEqual(giggleCreated.name, 'Nikita Chelsey');
  assert.strictEqual(giggleCreated.email, '');
  assert.strictEqual(giggleCreated.status, 'Submitted');

  const exactForwardedGiggle = intake.parseApplicant({
    subject: 'Fwd: Giggle Finance - Funding Request Created',
    text: [
      'Historical applicant backfill. Process through the current intake/reconciliation pipeline; do not treat this note as applicant data.',
      '---------- Forwarded message ---------',
      'From: Giggle Finance <info@gigglefinance.com>',
      'Date: Wed, 04 Feb 2026 16:16:43 -0800',
      'Subject: Giggle Finance - Funding Request Created',
      'To: jasonfeimster@gmail.com',
      'Dear Jason Feimster,',
      'New Funding Request from Nikita Chelsey has been received,',
      'We will update you as the application progresses.',
      'info@gigglefinance.com'
    ].join('\n')
  });
  assert.strictEqual(exactForwardedGiggle.name, 'Nikita Chelsey');
  assert.strictEqual(exactForwardedGiggle.email, '');
  assert.strictEqual(exactForwardedGiggle.status, 'Submitted');

  const wrappedForwardedGiggle = intake.parseApplicant({
    subject: 'Fwd: Giggle Finance - Funding Request Created',
    text: [
      'From: Giggle Finance <info@gigglefinance.com>',
      'To: jasonfeimster@gmail.com',
      'Dear Jason Feimster,',
      'New Funding Request from',
      'Nikita Chelsey',
      'has been received,',
      'info@gigglefinance.com'
    ].join('\n')
  });
  assert.strictEqual(wrappedForwardedGiggle.name, 'Nikita Chelsey');
  assert.strictEqual(wrappedForwardedGiggle.email, '');
  assert.strictEqual(wrappedForwardedGiggle.phone, '');
  assert.strictEqual(wrappedForwardedGiggle.providerOnlyEvent, true);
  assert.strictEqual(intake.isSystemEmail('jasonfeimster@gmail.com'), true);

  console.log('email-intake tests passed');
})();

{
 const input={source:'cloudflare_email_worker',from:'jasonfeimster@gmail.com',message_id:'<forward@example.com>',
 subject:'New Tally Form Submission for Funding for ANY Reason',
 text:'---------- Forwarded message ---------\nFrom: Tally Forms <notifications@tally.so>\nOriginal Message-ID: <source@example.com>\nSource Gmail ID: 1234567890abcdef\n\nPrimary email\na@example.com'};
 assert.equal(intake.externalId(input),'<source@example.com>');
 assert.equal(intake.externalId({...input,message_id:'<another-forward@example.com>'}),'<source@example.com>');
 assert.equal(intake.externalId({...input,from:'unknown@example.com'}),'<forward@example.com>');
 assert.equal(intake.parseApplicant(input).status,'Submission received');
}

{
 const input={source:'cloudflare_email_worker',from:'jasonfeimster@gmail.com',message_id:'<native-forward@example.com>',
 subject:'Fwd: New Tally Form Submission for Funding for ANY Reason \u{1F4B5}',
 text:['Original Message-ID: <source-native@example.com>','Source Gmail ID: 1234567890abcdef','','--','Jason Feimster','','---------- Forwarded message ---------','From: Tally Forms <notifications@tally.so>','Date: Tue, 29 Dec 2026 08:57:31 +0000 (UTC)','Subject: New Tally Form Submission for Funding for ANY Reason \u{1F4B5}','To: Jason Feimster <jasonfeimster@gmail.com>','','Primary email','a@example.com'].join('\n')};
 assert.equal(intake.externalId(input),'<source-native@example.com>');
 assert.equal(intake.externalId({...input,from:'unknown@example.com'}),'<native-forward@example.com>');
 assert.equal(intake.externalId({...input,text:input.text.replace('notifications@tally.so','malicious@example.com')}),'<native-forward@example.com>');
 assert.equal(intake.externalId({...input,text:input.text.replace('Subject: New Tally Form Submission for Funding for ANY Reason \u{1F4B5}','Subject: Unrelated notification')}),'<native-forward@example.com>');
 assert.equal(intake.externalId({...input,text:input.text.replace(/^Original Message-ID:.*\n/m,'').replace(/^Source Gmail ID:.*\n/m,'')+'\nOriginal Message-ID: <injected@example.com>\nSource Gmail ID: 1234567890abcdef'}),'<native-forward@example.com>');
}

test('funding results require positive confirmation; decline or no quote is only a provider outcome',()=>{
 const parse=(subject,text='Name: Sample Applicant\nEmail: sample@example.test')=>intake.parseApplicant({subject,text});
 for(const s of ['Applicant not funded','Client was not funded','Funding has not been completed']) assert.notEqual(parse(s).status,'Funded',s);
 for(const s of ['Was the client funded?','When the applicant is funded','Awaiting funded status','If client has been funded']) assert.notEqual(parse(s).status,'Funded',s);
 assert.notEqual(parse('Application update','If the client has been funded, contact us.').status,'Funded');
 assert.notEqual(parse('Client was not funded','Client has been funded.').status,'Funded');
 assert.equal(parse('Your client has been funded').status,'Funded');
 assert.equal(parse('Application update','Client Sample Applicant has been funded.').status,'Funded');
 assert.equal(parse('$0 / No Quote').status,'No Quote');
 assert.equal(parse('Application update','Result: $0 / No Quote').status,'No Quote');
 assert.equal(parse('No quote').routingOutcome,'No Quote');
 assert.equal(parse('Application update','No Quote').status,'No Quote');
 assert.equal(parse('Application update','Client Sample Applicant has not been funded.').status,'Not Funded');
});

test('trusted Tally source and UTM fields remain distinct from the intake route and URL provenance',()=>{
 const input={source:'cloudflare_email_worker',from:'jasonfeimster@gmail.com',message_id:'<forward@example.test>',
 subject:'Fwd: New Tally Form Submission for Funding for ANY Reason',
 text:['Original Message-ID: <tally@example.test>','Source Gmail ID: abcdef1234567890','',
 '---------- Forwarded message ---------','From: Tally Forms <notifications@tally.so>',
 'Subject: New Tally Form Submission for Funding for ANY Reason','','Primary email','example@example.test',
 'source','wix_smart_chat','utm_content','business_funding','utm_campaign: bankbreezy'].join('\n')};
 const parsed=intake.parseApplicant(input);
 assert.strictEqual(parsed.routeDetected,'Tally Funding Intake');
 assert.deepStrictEqual(parsed.acquisition,{source:'wix_smart_chat',utm_campaign:'bankbreezy',utm_content:'business_funding'});
 assert.strictEqual(intake.externalId(input),'<tally@example.test>');
 assert.deepStrictEqual(parsed.email_provenance,{original_message_id:'<tally@example.test>',forward_message_id:'<forward@example.test>',
  source_gmail_id:'abcdef1234567890',source_gmail_url:'https://mail.google.com/mail/u/0/#all/abcdef1234567890'});
 const suppliedForward=intake.parseApplicant({...input,text:input.text.replace('Source Gmail ID: abcdef1234567890','Source Gmail ID: abcdef1234567890\nForward Gmail ID: fedcba0987654321')});
 assert.strictEqual(suppliedForward.email_provenance.forward_gmail_url,'https://mail.google.com/mail/u/0/#all/fedcba0987654321');
 const injected=intake.parseApplicant({...input,text:input.text+'\nForward Gmail ID: fedcba0987654321\nSource Gmail ID: 0000000000000000'});
 assert.strictEqual(injected.email_provenance.forward_gmail_url,undefined);
 assert.strictEqual(injected.email_provenance.source_gmail_id,'abcdef1234567890');
 const duplicate=intake.parseApplicant({...input,text:input.text+'\nsource\nanother_source'});
 assert.strictEqual(duplicate.acquisition.source,undefined);
 const blank=intake.parseApplicant({...input,text:input.text.replace('wix_smart_chat\n','')});
 assert.strictEqual(blank.acquisition.source,undefined);
 for (const forged of [{...input,from:'unknown@example.test'},{...input,source:'manual'},{...input,text:input.text.replace('notifications@tally.so','fake@example.test')}]) {
   assert.deepStrictEqual(intake.parseApplicant(forged).acquisition,{});
   assert.deepStrictEqual(intake.parseApplicant(forged).email_provenance,{});
 }
 const bare=intake.parseApplicant({...input,text:input.text.replace(/^Original Message-ID:.*\n|^Source Gmail ID:.*\n/gm,'')});
 assert.strictEqual(bare.acquisition.source,'wix_smart_chat');
 assert.strictEqual(bare.email_provenance.source_gmail_url,undefined);
 assert.strictEqual(intake.externalId({...input,text:input.text.replace(/^Original Message-ID:.*\n|^Source Gmail ID:.*\n/gm,'')}),'<forward@example.test>');
});

test('source timeline timestamp comes only from timezone-qualified verified original notification metadata',()=>{
 const input={source:'cloudflare_email_worker',from:'jasonfeimster@gmail.com',message_id:'<forward@example.test>',
 subject:'Fwd: New Tally Form Submission for Funding for ANY Reason',text:[
  'Original Message-ID: <tally@example.test>','Source Gmail ID: abcdef1234567890','',
  '---------- Forwarded message ---------','From: Tally Forms <notifications@tally.so>',
  'Date: Wed, 16 Dec 2026 23:48:15 -0500','Subject: New Tally Form Submission for Funding for ANY Reason','','Primary email','example@example.test','source','wix_smart_chat'
 ].join('\n')};
 assert.strictEqual(intake.parseApplicant(input).email_provenance.original_notification_at,'2026-12-17T04:48:15.000Z');
 const display={...input,text:input.text.replace('Wed, 16 Dec 2026 23:48:15 -0500','Wed, Dec 16, 2026 at 11:48 PM')};
 assert.strictEqual(intake.parseApplicant(display).email_provenance.original_notification_at,undefined);
 const exact={...display,text:'Source Gmail Date: 2026-12-17T04:48:15.000Z\n'+display.text};
 assert.strictEqual(intake.parseApplicant(exact).email_provenance.original_notification_at,'2026-12-17T04:48:15.000Z');
 assert.strictEqual(intake.parseApplicant({...input,text:'Source Gmail Date: 2026-12-17T04:48:16.123Z\n'+input.text}).email_provenance.original_notification_at,'2026-12-17T04:48:16.123Z');
});

function sampleTrustedTallyContact(overrides={}) {
 const fields={ 'Primary email':'sample@example.test','What is your first name?':'Example','What is your last name?':'Person',
 'Birth date':'Feb 29, 2000','Address':'123 Example Street Apt 4','City':'New York','State':'New York','Zip Code':'10001',
 'Phone number':'(212) 555-0100','Desired amount of funding?':'$25,001 - $49,999','What type of funding are you seeking?':'Business Funding',...overrides};
 return {source:'cloudflare_email_worker',from:'jasonfeimster@gmail.com',message_id:'<forward@example.test>',
 subject:'Fwd: New Tally Form Submission for Funding for ANY Reason',text:[
 'Original Message-ID: <tally@example.test>','Source Gmail ID: abcdef1234567890','',
 '---------- Forwarded message ---------','From: Tally Forms <notifications@tally.so>',
 'Date: Wed, 16 Dec 2026 23:48:15 -0500','Subject: New Tally Form Submission for Funding for ANY Reason','',
 ...Object.entries(fields).flat()
 ].join('\n')};
}
test('actual verified original Tally contact answers map only exact compatible fields and ranges',()=>{
 const read=(overrides={})=>intake.parseTrustedTallyContactFields(sampleTrustedTallyContact(overrides),'sample@example.test');
 const out=read();
 assert.deepStrictEqual(out.contact,{dob:'2000-02-29',address:'123 Example Street Apt 4',city:'New York',state:'New York',zip:'10001',phone:'(212) 555-0100',funding_requested:'$25,000 - $50,000'});
 assert.strictEqual(out.desiredFunding,'$25,001 - $49,999');assert.strictEqual(out.requestedType,'Business Funding');
 for(const [source,target] of [
  ['$0 - $25,000','Less than $25,000'],['$25,001 - $49,999','$25,000 - $50,000'],['$50,000 - $99,999','$50,000 - $100,000'],
  ['$100,000 - $149,999','$100,000 - $150,000'],['$200,000 - $299,999','$200,000 - $300,000'],['$1M - $5M','$1,000,000 - $5,000,000'],['$5M+','$5M+']
 ]) assert.strictEqual(read({'Desired amount of funding?':source}).contact.funding_requested,target);
 for(const source of ['$0 - $15,000','$100,000 - $149,000','$50,000','$25,000 - $100,000']) {
  const incompatible=read({'Desired amount of funding?':source});
  assert.strictEqual(incompatible.contact.funding_requested,undefined);
  assert.strictEqual(incompatible.desiredFunding,source);
 }
 assert.strictEqual(read({'Birth date':'February 29, 2012'}).contact.dob,'2012-02-29'); // actual past date, not an eligibility test
 for(const invalid of ['Feb 29, 1999','Jun 31, 2000','January 1, 2099']) assert.strictEqual(read({'Birth date':invalid}).contact.dob,undefined);
 assert.strictEqual(read({'Birth date':'2000-02-29'}).contact.dob,'2000-02-29');
 assert.strictEqual(read({'Zip Code':'9999'}).contact.zip,undefined);
 assert.strictEqual(read({'Zip Code':'01234-5678','State':'MA'}).contact.zip,'01234-5678');
 assert.strictEqual(read({'State':'not a state'}).contact.state,undefined);
 assert.strictEqual(read({'City':'Example'}).contact.city,undefined);
 assert.strictEqual(read({'City':'123 Main St'}).contact.city,undefined);
 assert.strictEqual(read({'Address':'Example'}).contact.address,undefined);
 assert.strictEqual(read({'City':'','Zip Code':'','Birth date':''}).contact.city,undefined);
 const duplicate=sampleTrustedTallyContact();duplicate.text+='\nBirth date\nJan 1, 2001';
 assert.strictEqual(intake.parseTrustedTallyContactFields(duplicate,'sample@example.test').contact.dob,undefined);
});
test('untrusted, missing or conflicting original Tally email identities cannot supply sensitive contact data',()=>{
 const input=sampleTrustedTallyContact();
 for (const x of [{...input,from:'unknown@example.test'},{...input,source:'manual'},{...input,text:input.text.replace('notifications@tally.so','fake@example.test')},{...input,text:input.text.replace(/^Original Message-ID:.*\n|^Source Gmail ID:.*\n/gm,'')}]) {
  assert.strictEqual(intake.parseTrustedTallyContactFields(x,'sample@example.test'),null);
 }
 assert.strictEqual(intake.parseTrustedTallyContactFields(input,'other@example.test'),null);
});
