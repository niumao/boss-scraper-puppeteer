const puppeteer = require('puppeteer');

const url = 'https://item.m.jd.com/product/100026667884.html?_m2wq_ismiao=1';

(async () => {
    const browser = await puppeteer.launch({
        //devtools: true,
        headless: true,
        defaultViewport: null,
        args: [
            //'--window-size=360,640',
            '--no-sandbox',
            '--user-data-dir=./pdata'
        ],
    })
    const page = await browser.newPage()
    await page.emulate(puppeteer.devices['iPhone 11 Pro'])
    let qp_ing = false
    while(!qp_ing){
        await page.goto(url)
        try{
            await page.waitForSelector('#buyBtn2', {timeout: 1000})
            let class_names = await page.$eval('#buyBtn2', el => el.className)
            if(class_names == "btn btn_m_red"){
                await page.click('#buyBtn2')
                await page.waitForNavigation({timeout: 1300})
                await page.click('#btnPayOnLine > a')
                await page.waitForNavigation({timeout: 1500})
                let title = await page.waitForSelector('#head > title', el => el.innerText)
                if(title == '京东收银台'){
                    qp_ing = true
                }
            }
        }catch(err){
            console.log(err)
        }
    }
})()

