// https://m.58.com/zjk/ershoufang/47841927639738x.shtml
// https://zjk.58.com/ershoufang/47841927639738x.shtm
// https://zjk.58.com/dcrxjzjkhlx/ershoufang/p3/

// https://m.58.com/esf-ajax/property/info/list/?city_id=3328&area_id=3338&shangquan_id=115006&page=2&page_size=25&is_ax_partition=0
// https://m.58.com/esf-ajax/property/info/list/?city_id=3328&area_id=3338&shangquan_id=115006&page=3&page_size=25&is_ax_partition=0

// C:\Users\Administrator\AppData\Local\google\Chrome\Application

const puppeteer = require('puppeteer')
const fs = require('fs')

const url = "https://zjk.58.com/donghuayuanzjk/ershoufang/"

const header_names = ["价格", "单价", "面积", "格局", "小区", "楼层", "县", "镇", "代理公司", "代理人", "产权性质", "物业类型", "产权年限", "房本年限", "发布公司", "发布时间", "链接"]

let csvContent = "data:text/csv;charset=utf-8,"
csvContent = ""

header_names.forEach((header)=> csvContent += header+"\t" )
csvContent = csvContent + "\r\n"
try {
    const data = fs.writeFileSync('./58.csv', csvContent)
} catch (err) {
    console.error(err)
}

check_null = async (page, label) =>{
    try{
        return await page.$eval(label, el => el.innerText)
    }catch(err){
        console.log(err)
        return "null"
    }
}

(async () => {
    const browser = await puppeteer.launch({
        headless: false,
        defaultViewport: null,
        args: [
            '--window-size=1920,1080', '--no-sandbox'
        ],
        executablePath: 'C:\\Users\\Administrator\\AppData\\Local\\google\\Chrome\\Application\\chrome.exe',
    })
    const page = await browser.newPage()
    await page.goto(url)
    let link_sum = []
    let link_arr = await page.$$eval('.list-left > section:nth-child(3) > div > a', (arr) => arr.map((el)=> el.href.split('?')[0]))
    link_sum = link_sum.concat(link_arr)
    let is_next = true
    while(is_next){
        await page.waitForTimeout(3000)
        try{
            let pn_arr = await page.$eval('.list-left > section.pagination-wrap > div > a.next.next-active', el => el)
        }catch(err){
            is_next = false
        }finally{
            if(is_next){
                let link_arr = await page.$$eval('.list-left > section:nth-child(3) > div > a', (arr) => arr.map((el)=> el.href.split('?')[0]))
                link_sum = link_sum.concat(link_arr)
                await page.click('.list-left > section.pagination-wrap > div > a.next.next-active')
            }
        }
    }
    link_sum.forEach(el => {
        //"价格", "单价", "面积", "格局", "小区", "楼层", "县", "镇", "代理公司", "代理人", "产权性质", "物业类型", "产权年限", "房本年限", "发布公司", "发布时间", "链接"
        let id = el.split('/')[4].split('.')[0]
        await page.goto(el)
        let price = await check_null(page, '.maininfo-price-wrap > span.maininfo-price-num')
        let unit_price = await check_null(page, '.maininfo-avgprice-price')
        let house_area = await check_null(page, '.maininfo-model-item-2 > div.maininfo-model-strong > i')
        let house_type = await check_null(page, '.maininfo-model-strong')
        let community_name = await check_null(page, '.maininfo-community > div:nth-child(1) > a')
        let house_floor = await check_null(page, '.maininfo-model-weak')
        let county_name = await check_null(page, '.maininfo-community-item-name > a:nth-child(1)')
        let town_name = await check_null(page, '.maininfo-community-item-name > a:nth-child(2)')
        let agent_company = await check_null(page, '.maininfo-broker-info-company')
        let agent_name = await check_null(page, '.maininfo-broker-info-name')
        let house_right = await check_null(page, '.houseInfo-main-item-name')
        let property_type = await check_null(page, '.houseInfo-main-item-label')
        let property_limit = await check_null(page, '.houseInfo-main-item-label')

        let house_age = await check_null(page, '.maininfo-model-strong')

        let public_people = await check_null(page, '.houseInfo-main-item-name > a')
        let public_date = await check_null(page, '.maininfo-model-strong')
        let link = await check_null(page, '.houseInfo-main-item-name')

        let content = id + "\t" + price + "\t" + unit_price + "\t" + community_name + "\t" + county_name + "\t" + town_name + "\t" + agent_name + "\t" + agent_company + "\t" + 
                house_type + "\t" + house_floor + "\t" + house_area + "\t" + house_attribute + "\t" + house_purpose + "\t" + property_type + "\t" + property_limit + "\t" + 
                house_age + "\t" + public_people + "\t" + public_date + "\t" + link + "\t" + house_right + "\r\n"
        
        try {
            fs.appendFileSync('./lianjia.csv', content)
        } catch (err) {
            console.error(err)
        }
    })

    await browser.close()
})()
