const puppeteer = require('puppeteer');
const {insert_esf, check_esf, close_esf} = require('./db.js');


(async () => {
    let url = 'https://zjk.lianjia.com/ershoufang/shacheng/'
    const browser = await puppeteer.launch({
        headless: false,
        defaultViewport: null,
        args: [
            '--window-size=1920,1080', '--no-sandbox'
        ],
    })
    const page = await browser.newPage()
    await page.setRequestInterception(true)
    page.on('request', (req) => {
        if(req.resourceType() === 'image'){
            req.abort();
        }
        else {
            req.continue();
        }
    })
    await page.goto(url, { waitUntil: 'networkidle0'})
    let pn_arr = await page.$$eval('div.page-box > a', (arr) => arr.map((el)=> el.text))
    pc = pn_arr[pn_arr.length - 1]
    if(pn_arr[pn_arr.length - 1] == '下一页', el => el.innerText) pc = pn_arr[pn_arr.length - 2]
    let house_pages = []
    for(let pn = 1; pn <= 2; pn++){
        await page.goto(url+"pg"+pn, { waitUntil: 'networkidle0'})
        let house_list = await page.$$eval('.leftContent > ul > li', (arr) => arr.map((el)=> el.firstElementChild.href))
        house_list.forEach(el=>house_pages.push(el))
    }
    for(let house_idx = 0; house_idx < house_pages.length; house_idx++){
        await page.goto(house_pages[house_idx], { waitUntil: 'networkidle0'})
        let house_id = house_pages[house_idx].split('/')[4].split('.')[0]
        let price = await page.$eval('.content div.price span.total', el => el.innerText)
        let community = await page.$eval('.aroundInfo .communityName a.info', el => el.innerText)
        let county = await page.$eval('.areaName .info a:nth-child(1)', el => el.innerText)
        let town = await page.$eval('.areaName .info a:nth-child(2)', el => el.innerText)
        // let agent_name = await page.$eval('#zuanzhan > div > div > div > div > div > a', el => el.innerText)
        // let agent_company = await page.$eval('#zuanzhan > div > div > div> div> div > div', el => el.innerText)
        // let agent_call = await page.$eval('#zuanzhan > div > div > div:nth-child(3) > div:nth-child(3)', el => el.innerText)
        let house_info1 = await page.$eval('.base .content ul', el => {
            let child_obj = {}
            for(let idx = 0; idx < el.childElementCount; idx++){
                let name_len = el.children[idx].children[0].innerText.length
                let obj = el.children[idx].innerText
                child_obj[obj.substr(0,name_len)] = obj.substr(name_len)
            }
            return child_obj
        })
    
        let house_info2 = await page.$eval('.transaction .content ul', el => {
            let child_obj = {}
            for(let idx = 0; idx < el.childElementCount; idx++){
                let name_len = el.children[idx].children[0].innerText.length
                let obj = el.children[idx].innerText
                child_obj[obj.substr(0,name_len)] = obj.substr(name_len)
            }
            return child_obj
        })

        let cur_date = new Date().toJSON().split('T')[0]

        check_esf(house_id, (err, obj)=>{
            if(obj.length == 0){
                obj = {'price': '233333'}
            }else{
                obj = obj[obj.length - 1]
            }
            for (const property in obj) {
                if(obj[property] != price){
                    let area = house_info1.hasOwnProperty('建筑面积') ? house_info1['建筑面积'] : ''
                    let unit_price = '' + parseInt(parseInt(price) / parseInt(area) * 10000)
                    let floor = house_info1.hasOwnProperty('所在楼层') ? house_info1['所在楼层'] : ''
                    let property = house_info2.hasOwnProperty('交易权属') ? house_info1['交易权属'] : ''
                    let type = house_info2.hasOwnProperty('房屋用途') ? house_info1['房屋用途'] : ''
                    let hang_at = house_info2.hasOwnProperty('挂牌时间') ? house_info1['挂牌时间'] : ''
                    let mortgage = house_info2.hasOwnProperty('抵押信息') ? house_info1['抵押信息'] : ''
                    //h_id, price, area, unit_price, community, floor, town, property, type, hang_at, mortgage, update_at
                    insert_esf([house_id, price, area, unit_price, community, floor, county, town, property, type, hang_at, mortgage, cur_date ])
                }
            }
        })
    }
    close_esf()
    await browser.close()
})()
