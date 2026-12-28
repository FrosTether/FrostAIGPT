import {test} from "node:test";
import assert from "node:assert/strict";
import {chromium} from "playwright-core";
import {database} from "./database.ts";
import {sha256Hex} from "../lib/access.ts";
import worker from "../dist/worker.js";
test("Cookie FINP mobile entry: dictation stays draft, review, local confirmation, download",async(t)=>{
  const browser=await chromium.launch({headless:true, ...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
  t.after(()=>browser.close());
  const {db,raw}=database();
  const owner="owner-restaurant", token="d".repeat(64), now=Date.now();
  raw.prepare("INSERT INTO users (id,public_key,name,status,created) VALUES (?,?,?,?,?)").run(owner,owner,"Operator","active",now);
  raw.prepare("INSERT INTO sessions (token_hash,user_id,created,expires) VALUES (?,?,?,?)").run(await sha256Hex(token),owner,now,now+3600000);
  const env={DB:db,OWNER_USER_IDS:owner};
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:"block",acceptDownloads:true});
  page.setDefaultTimeout(7000);
  await page.context().addCookies([{name:"fz_session",value:token,url:"https://test.invalid",httpOnly:true,secure:true,sameSite:"Strict"}]);
  const errors=[], external=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.addInitScript(()=>{
    class Recognition {
      start(){setTimeout(()=>{const result=[{transcript:"two burgers and one iced tea"}];result.isFinal=true;this.onresult?.({resultIndex:0,results:[result]});this.onend?.();},20);}
      stop(){}
    }
    Object.defineProperty(window,"SpeechRecognition",{value:Recognition,configurable:true});
  });
  await page.route("**/*",async(route)=>{
    const r=route.request();
    if(new URL(r.url()).origin!=="https://test.invalid"){external.push(r.url());return route.abort();}
    const response=await worker.fetch(new Request(r.url(),{method:r.method(),headers:await r.allHeaders(),body:r.postDataBuffer()}),env);
    await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
  });
  await page.goto("https://test.invalid/cookie");
  await page.getByRole("button",{name:"FINP",exact:true}).click();
  await page.getByRole("heading",{name:"FINP restaurant"}).waitFor();
  const config={locationId:"cafe",locationName:"Cafe",items:[
    {id:"b",name:"Burger",aliases:["burgers"],priceCents:800,active:true,requiresModifiers:false},
    {id:"t",name:"Iced tea",aliases:[],priceCents:200,active:true,requiresModifiers:false}]};
  await page.getByLabel("Restaurant menu JSON").fill(JSON.stringify(config));
  await page.getByRole("button",{name:"Import menu snapshot"}).click();
  await page.getByRole("button",{name:"Dictate order"}).waitFor();
  await page.getByRole("button",{name:"Dictate order"}).click();
  await page.getByText("Check the transcript, then tap Review order.").waitFor();
  assert.equal(await page.getByLabel("Order transcript").inputValue(),"two burgers and one iced tea");
  assert.equal(raw.prepare("SELECT COUNT(*) n FROM finp_tickets").get().n,0);
  await page.getByRole("button",{name:"Review order"}).click();
  await page.getByText("Snapshot subtotal: $18.00",{exact:true}).waitFor();
  assert.equal(raw.prepare("SELECT COUNT(*) n FROM finp_tickets WHERE confirmed IS NOT NULL").get().n,0);
  await page.getByLabel("Order transcript").fill("two burgers without pickles");
  assert.equal(await page.getByRole("button",{name:"Confirm reviewed order locally"}).count(),0);
  await page.getByRole("button",{name:"Review order"}).click();
  await page.getByText("Order not understood exactly.",{exact:false}).waitFor();
  await page.getByLabel("Order transcript").fill("two burgers and one iced tea");
  await page.getByRole("button",{name:"Review order"}).click();
  await page.getByRole("button",{name:"Confirm reviewed order locally"}).click();
  await page.getByRole("heading",{name:"Reviewed locally — not submitted"}).waitFor();
  const waiter=page.waitForEvent("download");
  await page.getByRole("button",{name:"Download reviewed order"}).click();
  const download=await waiter;
  const stream=await download.createReadStream();let data="";for await(const chunk of stream)data+=chunk.toString();
  const order=JSON.parse(data);assert.equal(order.state,"reviewed_not_submitted");assert.equal(order.subtotalCents,1800);
  assert.equal(raw.prepare("SELECT COUNT(*) n FROM finp_tickets WHERE confirmed IS NOT NULL").get().n,1);
  assert.ok(await page.locator("html").evaluate(el=>el.scrollWidth-el.clientWidth<=1));
  await page.reload();await page.getByText("Reviewed · $18.00",{exact:false}).waitFor();
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
});
