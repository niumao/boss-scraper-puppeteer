const puppeteer = require('puppeteer')
const fs = require('fs')

const url = "https://zjk.lianjia.com/ershoufang/shacheng/"

const header_names = ["房屋编号", "价格", "单位价格", "小区", "县", "镇", "代理人", "代理公司", "联系电话", "房屋类型", "楼层", "面积",
    "朝向", "装修等级","梯户比例", "挂牌时间", "房屋属性", "上次交易", "房屋用途", "房屋年限", "产权所属", "抵押信息", "房本"]

let csvContent = "data:text/csv;charset=utf-8,"
csvContent = ""

header_names.forEach((header)=> csvContent += header+"\t" )
csvContent = csvContent + "\r\n"
try {
    const data = fs.writeFileSync('./lianjia.csv', csvContent)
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
        headless: true,
        defaultViewport: null,
        args: [
            '--window-size=1920,1080', '--no-sandbox'
        ],
    })
    const page = await browser.newPage()
    await page.goto(url)
    let pn_arr = await page.$$eval('div.page-box > a', (arr) => arr.map((el)=> el.text))
    pc = pn_arr[pn_arr.length - 1]
    if(pn_arr[pn_arr.length - 1] == '下一页') pc = pn_arr[pn_arr.length - 2]
    let house_pages = []
    for(let pn = 1; pn <= pc; pn++){
        await page.goto(url+"pg"+pn)
        let house_list = await page.$$eval('.leftContent > ul > li', (arr) => arr.map((el)=> el.firstElementChild.href))
        house_list.forEach(el=>house_pages.push(el))
    }
    for(let house_idx = 0; house_idx < house_pages.length; house_idx++){
	console.log(house_pages[house_idx])
        await page.goto(house_pages[house_idx])
        let house_id = house_pages[house_idx].split('/')[4].split('.')[0]
        let price = await check_null(page, '.content > div.price > span.total')
        let unit_price = await check_null(page, '.unitPrice > span')
        let community_name = await check_null(page, '.aroundInfo > .communityName > a.info')
        let county_name = await check_null(page, '.areaName > .info > a:nth-child(1)')
        let town_name = await check_null(page, '.areaName > .info > a:nth-child(2)')
        let agent_name = await check_null(page, '#zuanzhan > div > div > div > div > div > a')
        let agent_company = await check_null(page, '#zuanzhan > div > div > div> div> div > div')
        let agent_call = await check_null(page, '#zuanzhan > div > div > div:nth-child(3) > div:nth-child(3)')

        let house_type = await check_null(page, '.base > .content > ul > li:nth-child(1)')
        let house_floor = await check_null(page, '.base > .content > ul > li:nth-child(2)')
        let house_area = await check_null(page, '.base > .content > ul > li:nth-child(3)')
        let house_dire = await check_null(page, '.base > .content > ul > li:nth-child(7)')
        let house_lvl = await check_null(page, '.base > .content > ul > li:nth-child(9)')
        let house_lift = await check_null(page, '.base > .content > ul > li:nth-child(10)')
    
        let deal_hang_time = await check_null(page, '.transaction > .content > ul > li:nth-child(1) > span:nth-child(2)')
        let house_attribute = await check_null(page, '.transaction > .content > ul > li:nth-child(2) > span:nth-child(2)')
        let deal_last_time = await check_null(page, '.transaction > .content > ul > li:nth-child(3) > span:nth-child(2)')
        let house_purpose = await check_null(page, '.transaction > .content > ul > li:nth-child(4) > span:nth-child(2)')
        let house_age = await check_null(page, '.transaction > .content > ul > li:nth-child(5) > span:nth-child(2)')
        let house_right = await check_null(page, '.transaction > .content > ul > li:nth-child(6) > span:nth-child(2)')
        let house_mortgage = await check_null(page, '.transaction > .content > ul > li:nth-child(7) > span:nth-child(2)')
        let house_papper = await check_null(page, '.transaction > .content > ul > li:nth-child(8) > span:nth-child(2)')

        let content = house_id + "\t" + price + "\t" + unit_price + "\t" + community_name + "\t" + county_name + "\t" + town_name + "\t" + agent_name + "\t" + agent_company +
                 "\t" + agent_call + "\t" + house_type + "\t" + house_floor + "\t" + house_area + "\t" + house_dire + "\t" + house_lvl + "\t" + house_lift + "\t" + deal_hang_time +
                 "\t" + house_attribute + "\t" + deal_last_time + "\t" + house_purpose + "\t" + house_age + "\t" + house_right + "\t" + house_mortgage + "\t" + house_papper + "\r\n"
                 
        try {
            fs.appendFileSync('./lianjia.csv', content)
        } catch (err) {
            console.error(err)
        }
    }
    await browser.close()
})()
